import type { CapturedPhotoAsset } from '../services/photoService';

const DB_NAME = 'sistec_gatepass_onboarding';
const STORE_NAME = 'drafts';
const DB_VERSION = 1;
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export interface StudentOnboardingDraft {
  uid: string;
  fullName: string;
  contactNumber: string;
  branch: string;
  batchId: string;
  assignedTgUid: string;
  parentContact: string;
  photoUrl: string;
  photoAsset?: CapturedPhotoAsset | null;
  recoveryEmail: string;
  verifiedRecoveryEmail?: string | null;
  updatedAt: number;
}

export interface TgOnboardingDraft {
  uid: string;
  fullName: string;
  contactNumber: string;
  recoveryEmail: string;
  verifiedRecoveryEmail?: string | null;
  updatedAt: number;
}

function openDraftDatabase(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function putDraft<T extends { updatedAt: number }>(key: string, value: T): Promise<void> {
  const db = await openDraftDatabase();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function getDraft<T extends { updatedAt?: number }>(key: string): Promise<T | null> {
  const db = await openDraftDatabase();
  if (!db) return null;

  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const result = req.result as T | undefined;
        db.close();
        if (!result || typeof result !== 'object') {
          resolve(null);
          return;
        }
        if (
          typeof result.updatedAt === 'number' &&
          Date.now() - result.updatedAt > DRAFT_TTL_MS
        ) {
          void deleteDraft(key);
          resolve(null);
          return;
        }
        resolve(result);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function deleteDraft(key: string): Promise<void> {
  const db = await openDraftDatabase();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

function studentDraftKey(uid: string): string {
  return `STUDENT:${uid}`;
}

function tgDraftKey(uid: string): string {
  return `TG:${uid}`;
}

export async function saveStudentDraft(
  draft: Omit<StudentOnboardingDraft, 'updatedAt'>
): Promise<void> {
  if (!draft.uid) return;
  await putDraft(studentDraftKey(draft.uid), {
    ...draft,
    updatedAt: Date.now(),
  });
}

export async function loadStudentDraft(uid: string): Promise<StudentOnboardingDraft | null> {
  if (!uid) return null;
  return getDraft<StudentOnboardingDraft>(studentDraftKey(uid));
}

export async function clearStudentDraft(uid: string): Promise<void> {
  if (!uid) return;
  await deleteDraft(studentDraftKey(uid));
}

export async function saveTgDraft(
  draft: Omit<TgOnboardingDraft, 'updatedAt'>
): Promise<void> {
  if (!draft.uid) return;
  await putDraft(tgDraftKey(draft.uid), {
    ...draft,
    updatedAt: Date.now(),
  });
}

export async function loadTgDraft(uid: string): Promise<TgOnboardingDraft | null> {
  if (!uid) return null;
  return getDraft<TgOnboardingDraft>(tgDraftKey(uid));
}

export async function clearTgDraft(uid: string): Promise<void> {
  if (!uid) return;
  await deleteDraft(tgDraftKey(uid));
}
