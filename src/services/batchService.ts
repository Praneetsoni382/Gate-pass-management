import {
  collection,
  doc,
  getDocs,
  query,
  where,
  writeBatch,
  serverTimestamp,
  onSnapshot,
  Unsubscribe,
} from 'firebase/firestore';
import {
  db,
  OperationType,
  handleFirestoreError,
  timestampToMillis,
} from '../firebase';
import { AcademicBatch } from '../types';
import { buildAuditEventDoc } from './auditService';
import { makeSafeDocId } from '../utils/idGenerator';

const BATCHES_COLLECTION = 'batches';
const AUDIT_COLLECTION = 'gatePassAuditEvents';

export const batchService = {
  subscribeBatches(callback: (batches: AcademicBatch[]) => void): Unsubscribe {
    const q = query(
      collection(db, BATCHES_COLLECTION),
      where('status', 'in', ['ACTIVE', 'ARCHIVED'])
    );

    return onSnapshot(
      q,
      (snapshot) => {
        const list: AcademicBatch[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: data.id || d.id,
            name: data.name,
            academicYear: data.academicYear,
            departmentId: data.departmentId,
            status: data.status,
            createdAt: timestampToMillis(data.createdAt),
            updatedAt: timestampToMillis(data.updatedAt),
            createdBy: data.createdBy,
          };
        });
        list.sort((a, b) => b.createdAt - a.createdAt);
        callback(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, BATCHES_COLLECTION);
      }
    );
  },

  async seedDefaultBatchesIfEmpty(hodUid: string): Promise<void> {
    try {
      const snap = await getDocs(
        query(collection(db, BATCHES_COLLECTION), where('status', 'in', ['ACTIVE', 'ARCHIVED']))
      );
      if (!snap.empty) return;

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
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, BATCHES_COLLECTION);
    }
  },

  async createBatch(
    name: string,
    academicYear: string,
    departmentId: string,
    hodUid: string,
    hodName: string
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

    const audit = buildAuditEventDoc({
      actorUid: hodUid,
      actorRole: 'HOD',
      actorName: hodName,
      action: 'BATCH_CREATED',
      metadata: { batchId: id, batchName: payload.name, academicYear: payload.academicYear },
    });
    batch.set(doc(db, AUDIT_COLLECTION, audit.id), audit.payload);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `${BATCHES_COLLECTION}/${id}`);
    }

    return {
      ...payload,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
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

  async archiveBatch(batchId: string, batchName: string, hodUid: string, hodName: string): Promise<void> {
    const batch = writeBatch(db);
    batch.update(doc(db, BATCHES_COLLECTION, batchId), {
      status: 'ARCHIVED',
      updatedAt: serverTimestamp(),
    });

    const audit = buildAuditEventDoc({
      actorUid: hodUid,
      actorRole: 'HOD',
      actorName: hodName,
      action: 'BATCH_ARCHIVED',
      metadata: { batchId, batchName },
    });
    batch.set(doc(db, AUDIT_COLLECTION, audit.id), audit.payload);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${BATCHES_COLLECTION}/${batchId}`);
    }
  },
};
