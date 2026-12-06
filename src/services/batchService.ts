import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  limit,
  writeBatch,
  serverTimestamp,
} from 'firebase/firestore';
import {
  db,
  OperationType,
  handleFirestoreError,
  logFirestoreError,
  timestampToMillis,
} from '../firebase';
import { AcademicBatch } from '../types';
import { makeSafeDocId } from '../utils/idGenerator';

const BATCHES_COLLECTION = 'batches';

let cachedBatches: AcademicBatch[] | null = null;
let inFlightBatchesPromise: Promise<AcademicBatch[]> | null = null;
let batchCacheEpoch = 0;

function mapBatchDoc(data: Record<string, unknown>, id: string): AcademicBatch {
  return {
    id: (data.id as string) || id,
    name: String(data.name || ''),
    academicYear: String(data.academicYear || ''),
    departmentId: String(data.departmentId || ''),
    status: (data.status as AcademicBatch['status']) || 'ACTIVE',
    createdAt: timestampToMillis(data.createdAt),
    updatedAt: timestampToMillis(data.updatedAt),
    createdBy: String(data.createdBy || ''),
  };
}

export const batchService = {
  clearBatchCache(): void {
    batchCacheEpoch += 1;
    cachedBatches = null;
    inFlightBatchesPromise = null;
  },

  async fetchBatches(forceRefresh = false): Promise<AcademicBatch[]> {
    if (!forceRefresh && cachedBatches !== null) {
      return cachedBatches;
    }
    if (!forceRefresh && inFlightBatchesPromise) {
      return inFlightBatchesPromise;
    }

    const startEpoch = batchCacheEpoch;
    const promise = (async () => {
      try {
        const q = query(
          collection(db, BATCHES_COLLECTION),
          where('status', 'in', ['ACTIVE', 'ARCHIVED'])
        );
        const snapshot = await getDocs(q);
        const list = snapshot.docs.map((d) => mapBatchDoc(d.data(), d.id));
        list.sort((a, b) => b.createdAt - a.createdAt);
        if (batchCacheEpoch === startEpoch) {
          cachedBatches = list;
        }
        return list;
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, BATCHES_COLLECTION);
      }
    })();

    const tracked = promise.finally(() => {
      if (inFlightBatchesPromise === tracked) {
        inFlightBatchesPromise = null;
      }
    });

    if (!forceRefresh) {
      inFlightBatchesPromise = tracked;
    }
    return tracked;
  },

  async getBatchById(batchId: string): Promise<AcademicBatch | null> {
    const cleanId = batchId.trim();
    if (!cleanId) return null;
    try {
      const snap = await getDoc(doc(db, BATCHES_COLLECTION, cleanId));
      if (!snap.exists()) return null;
      return mapBatchDoc(snap.data(), snap.id);
    } catch (error) {
      logFirestoreError(error, OperationType.GET, `${BATCHES_COLLECTION}/${cleanId}`);
      return null;
    }
  },

  async seedDefaultBatchesIfEmpty(hodUid: string): Promise<void> {
    try {
      const snap = await getDocs(
        query(collection(db, BATCHES_COLLECTION), where('status', 'in', ['ACTIVE', 'ARCHIVED']), limit(1))
      );
      if (!snap.empty) return;

      const [existingStudents, existingInvites] = await Promise.all([
        getDocs(query(collection(db, 'users'), where('role', '==', 'STUDENT'), limit(1))),
        getDocs(query(collection(db, 'invites'), limit(1))),
      ]);
      if (!existingStudents.empty || !existingInvites.empty) return;

      const batch = writeBatch(db);
      const defaults = [
        {
          id: 'batch_2025_29',
          name: '2025 – 29',
          academicYear: '2025-2029',
          departmentId: 'First Year Engineering',
        },
        {
          id: 'batch_2024_28',
          name: '2024 – 28',
          academicYear: '2024-2028',
          departmentId: 'Computer Science & Engineering',
        },
      ];

      defaults.forEach((b) => {
        batch.set(doc(db, BATCHES_COLLECTION, b.id), {
          ...b,
          status: 'ACTIVE',
          createdBy: hodUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      await batch.commit();
      this.clearBatchCache();
    } catch (error) {
      logFirestoreError(error, OperationType.WRITE, BATCHES_COLLECTION);
    }
  },

  async createBatch(
    name: string,
    academicYear: string,
    departmentId: string,
    hodUid: string,
    _hodName: string
  ): Promise<AcademicBatch> {
    const id = makeSafeDocId('batch', `${name}_${Date.now()}`);
    const batch = writeBatch(db);

    const payload = {
      id,
      name: name.trim().slice(0, 60),
      academicYear: academicYear.trim().slice(0, 30),
      departmentId: departmentId.trim().slice(0, 100),
      status: 'ACTIVE' as const,
      createdBy: hodUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    batch.set(doc(db, BATCHES_COLLECTION, id), payload);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `${BATCHES_COLLECTION}/${id}`);
    }

    const created: AcademicBatch = {
      ...payload,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    batchCacheEpoch += 1;
    inFlightBatchesPromise = null;
    cachedBatches = cachedBatches ? [created, ...cachedBatches] : null;
    return created;
  },

  async findOrCreateBatchByNumber(
    batchNumberInput: string,
    existingBatches: AcademicBatch[],
    hodUid: string,
    hodName: string,
    departmentId = 'First Year Engineering'
  ): Promise<AcademicBatch> {
    const cleaned = batchNumberInput.trim().slice(0, 60);
    if (cleaned.length < 2) {
      throw new Error('Batch number must be at least 2 characters (e.g. 2025-29).');
    }

    const normalizeKey = (s: string) => s.toLowerCase().replace(/[\s–—-]+/g, '');
    const targetKey = normalizeKey(cleaned);
    const matched = existingBatches.find((b) => normalizeKey(b.name) === targetKey);
    if (matched) {
      return matched;
    }

    const derivedAcademicYear = cleaned.length >= 4 ? cleaned.slice(0, 30) : `${cleaned} Batch`;
    return this.createBatch(cleaned, derivedAcademicYear, departmentId, hodUid, hodName);
  },
};

