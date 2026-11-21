import { ImportedStudentRow, ImportedTGRow } from '../services/excelService';
import type {
  FailedProvisionRecord,
  ProvisionedCredentialRecord,
} from '../services/authService';

const IDB_NAME = 'sistec_gatepass_provisioning_buffer';
const IDB_STORE = 'jobs';

export interface ProvisioningBufferJob {
  key: string;
  hodUid: string;
  role: 'STUDENT' | 'TG';
  batchId?: string;
  batchName?: string;
  totalValidRows: number;
  processedCount: number;
  remainingStudentRows: ImportedStudentRow[];
  remainingTgRows: ImportedTGRow[];
  credentials: ProvisionedCredentialRecord[];
  failed: FailedProvisionRecord[];
  status: 'IN_PROGRESS' | 'PARTIAL' | 'COMPLETED';
  exported: boolean;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

const memoryFallback = new Map<string, ProvisioningBufferJob>();

function buildJobKey(hodUid: string, role: 'STUDENT' | 'TG'): string {
  return `prov_${hodUid}_${role}`;
}

function openBufferDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadProvisioningJob(
  hodUid: string,
  role: 'STUDENT' | 'TG'
): Promise<ProvisioningBufferJob | null> {
  if (!hodUid) return null;
  const key = buildJobKey(hodUid, role);
  const idb = await openBufferDb();
  if (!idb) {
    return memoryFallback.get(key) ?? null;
  }

  return new Promise((resolve) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        const result = req.result as ProvisioningBufferJob | undefined;
        resolve(result ?? memoryFallback.get(key) ?? null);
      };
      req.onerror = () => resolve(memoryFallback.get(key) ?? null);
    } catch {
      resolve(memoryFallback.get(key) ?? null);
    }
  });
}

export async function saveProvisioningJob(job: ProvisioningBufferJob): Promise<void> {
  const updated: ProvisioningBufferJob = {
    ...job,
    key: buildJobKey(job.hodUid, job.role),
    updatedAt: Date.now(),
  };
  memoryFallback.set(updated.key, updated);

  const idb = await openBufferDb();
  if (!idb) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.put(updated, updated.key);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function clearProvisioningJob(
  hodUid: string,
  role: 'STUDENT' | 'TG'
): Promise<void> {
  if (!hodUid) return;
  const key = buildJobKey(hodUid, role);
  memoryFallback.delete(key);

  const idb = await openBufferDb();
  if (!idb) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = idb.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
