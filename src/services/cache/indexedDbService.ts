import { GatePassRequest } from '../../types';

export const APP_CACHE_DB_NAME = 'sistec_gatepass_cache_v1';
export const APP_CACHE_DB_VERSION = 1;

export type AppCacheStoreName =
  | 'directories'
  | 'profiles'
  | 'historyPages'
  | 'photos'
  | 'uiPrefs'
  | 'meta';

export const ALL_CACHE_STORES: readonly AppCacheStoreName[] = [
  'directories',
  'profiles',
  'historyPages',
  'photos',
  'uiPrefs',
  'meta',
] as const;

const STORE_LIMITS: Record<AppCacheStoreName, number> = {
  directories: 60,
  profiles: 250,
  historyPages: 80,
  photos: 900,
  uiPrefs: 60,
  meta: 40,
};

export const MAX_IDB_PHOTO_BYTES = 64 * 1024 * 1024; // 64 MB bounded photo cache

export interface IndexedDbRecord<T = unknown> {
  key: string;
  value: T;
  uidScope: string;
  cachedAt: number;
  staleAt: number;
  expiresAt: number;
  lastAccessedAt: number;
  bytesEstimate: number;
  schemaVersion: number;
}

export interface IndexedDbHealth {
  available: boolean;
  dbName: string;
  schemaVersion: number;
  corruptedRecoveries: number;
  quotaEvictions: number;
  lastError?: string;
  totalEntries?: number;
  totalBytesEstimate?: number;
}

const SENSITIVE_FIELD_NAMES = new Set([
  'qrnonce',
  'password',
  'temppassword',
  'temporarypassword',
  'initialpassword',
  'defaultpassword',
  'resetpassword',
  'oobcode',
  'token',
  'idtoken',
  'accesstoken',
  'refreshtoken',
  'recoveryidtoken',
  'secret',
  'privatekey',
  'clientsecret',
  'fcmtoken',
  'pushtoken',
  'credentialpayload',
]);

export function stripSensitivePassFields(req: GatePassRequest): GatePassRequest {
  const { qrNonce: _ignoredQrNonce, ...safe } = req;
  return safe;
}

/**
 * Recursively strips sensitive credentials, QR nonces, and tokens before
 * writing any structure into browser IndexedDB.
 */
export function sanitizeForIndexedDb<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;

  // Preserve Blob / Uint8Array photo binary objects as-is
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return value;
  }
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForIndexedDb(item)) as unknown as T;
  }

  const record = value as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (SENSITIVE_FIELD_NAMES.has(k.trim().toLowerCase())) {
      continue;
    }
    cleaned[k] = sanitizeForIndexedDb(v);
  }
  return cleaned as T;
}

function estimateBytes(value: unknown): number {
  if (value === null || value === undefined) return 8;
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return value.size;
  }
  if (typeof value === 'string') {
    return value.length * 2;
  }
  try {
    return JSON.stringify(value).length * 2;
  } catch {
    return 1024;
  }
}

export interface IndexedDbStorageAdapter {
  getRecord<T>(store: AppCacheStoreName, key: string): Promise<IndexedDbRecord<T> | null>;
  putRecord<T>(store: AppCacheStoreName, record: IndexedDbRecord<T>): Promise<boolean>;
  deleteRecord(store: AppCacheStoreName, key: string): Promise<void>;
  listRecords(store: AppCacheStoreName): Promise<IndexedDbRecord<unknown>[]>;
  clearStore(store: AppCacheStoreName): Promise<void>;
  clearAll(): Promise<void>;
  isAvailable(): boolean;
}

let customTestAdapter: IndexedDbStorageAdapter | null = null;
let openDbPromise: Promise<IDBDatabase | null> | null = null;
let idbAvailable = typeof indexedDB !== 'undefined';
let corruptedRecoveries = 0;
let quotaEvictions = 0;
let lastError: string | undefined;

export function setIndexedDbTestAdapter(adapter: IndexedDbStorageAdapter | null): void {
  customTestAdapter = adapter;
  openDbPromise = null;
  idbAvailable = adapter ? adapter.isAvailable() : typeof indexedDB !== 'undefined';
}

function isQuotaError(err: unknown): boolean {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    msg.toLowerCase().includes('quota')
  );
}

function isCorruptionOrVersionError(err: unknown): boolean {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';
  return (
    name === 'VersionError' ||
    name === 'InvalidStateError' ||
    name === 'UnknownError' ||
    name === 'NotFoundError'
  );
}

function deleteNativeDatabase(): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve();
  return new Promise((resolve) => {
    try {
      const req = indexedDB.deleteDatabase(APP_CACHE_DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

function openNativeDatabase(retriedAfterDelete = false): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    idbAvailable = false;
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(APP_CACHE_DB_NAME, APP_CACHE_DB_VERSION);

      req.onupgradeneeded = () => {
        const db = req.result;
        for (const storeName of ALL_CACHE_STORES) {
          if (!db.objectStoreNames.contains(storeName)) {
            const store = db.createObjectStore(storeName, { keyPath: 'key' });
            store.createIndex('uidScope', 'uidScope', { unique: false });
            store.createIndex('lastAccessedAt', 'lastAccessedAt', { unique: false });
          }
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        // Verify all expected object stores exist; otherwise recreate
        const missingStore = ALL_CACHE_STORES.some(
          (name) => !db.objectStoreNames.contains(name)
        );
        if (missingStore) {
          db.close();
          if (!retriedAfterDelete) {
            corruptedRecoveries += 1;
            void deleteNativeDatabase().then(() => {
              resolve(openNativeDatabase(true));
            });
            return;
          }
          idbAvailable = false;
          resolve(null);
          return;
        }

        db.onversionchange = () => {
          db.close();
          openDbPromise = null;
        };
        idbAvailable = true;
        resolve(db);
      };

      req.onerror = () => {
        const err = req.error;
        lastError = err?.message || 'IndexedDB open failed';
        if (!retriedAfterDelete && isCorruptionOrVersionError(err)) {
          corruptedRecoveries += 1;
          void deleteNativeDatabase().then(() => {
            resolve(openNativeDatabase(true));
          });
          return;
        }
        idbAvailable = false;
        resolve(null);
      };

      req.onblocked = () => {
        lastError = 'IndexedDB open blocked by another tab upgrade';
        resolve(null);
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err || '');
      idbAvailable = false;
      resolve(null);
    }
  });
}

async function getDb(): Promise<IDBDatabase | null> {
  if (customTestAdapter) return null;
  if (!openDbPromise) {
    openDbPromise = openNativeDatabase(false).then((db) => {
      if (!db) {
        openDbPromise = null;
      }
      return db;
    });
  }
  return openDbPromise;
}

function runIdbTransaction<T>(
  db: IDBDatabase,
  storeName: AppCacheStoreName,
  mode: IDBTransactionMode,
  executor: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const request = executor(store);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    } catch (err) {
      reject(err);
    }
  });
}

async function listNativeRecords(store: AppCacheStoreName): Promise<IndexedDbRecord<unknown>[]> {
  const db = await getDb();
  if (!db) return [];
  try {
    const rows = await runIdbTransaction<IndexedDbRecord<unknown>[]>(db, store, 'readonly', (os) =>
      os.getAll()
    );
    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    if (isCorruptionOrVersionError(err)) {
      corruptedRecoveries += 1;
      openDbPromise = null;
      await deleteNativeDatabase();
    }
    return [];
  }
}

async function deleteNativeRecord(store: AppCacheStoreName, key: string): Promise<void> {
  const db = await getDb();
  if (!db) return;
  try {
    await runIdbTransaction(db, store, 'readwrite', (os) => os.delete(key));
  } catch {
    // Best-effort cleanup
  }
}

async function enforceStoreCaps(store: AppCacheStoreName): Promise<void> {
  const rows = customTestAdapter
    ? await customTestAdapter.listRecords(store)
    : await listNativeRecords(store);

  const maxCount = STORE_LIMITS[store] || 60;
  let totalBytes = rows.reduce((sum, r) => sum + (r.bytesEstimate || 0), 0);

  const needsCountPrune = rows.length > maxCount;
  const needsPhotoBytePrune = store === 'photos' && totalBytes > MAX_IDB_PHOTO_BYTES;
  if (!needsCountPrune && !needsPhotoBytePrune) return;

  const sortedOldestFirst = [...rows].sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
  let remainingCount = rows.length;

  for (const row of sortedOldestFirst) {
    const overCount = remainingCount > maxCount;
    const overBytes = store === 'photos' && totalBytes > MAX_IDB_PHOTO_BYTES;
    if (!overCount && !overBytes) break;

    if (customTestAdapter) {
      await customTestAdapter.deleteRecord(store, row.key);
    } else {
      await deleteNativeRecord(store, row.key);
    }
    remainingCount -= 1;
    totalBytes = Math.max(0, totalBytes - (row.bytesEstimate || 0));
  }
}

async function pruneOldestAcrossStores(stores: AppCacheStoreName[], fraction = 0.35): Promise<void> {
  quotaEvictions += 1;
  for (const store of stores) {
    const rows = customTestAdapter
      ? await customTestAdapter.listRecords(store)
      : await listNativeRecords(store);
    if (rows.length === 0) continue;
    const sorted = [...rows].sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);
    const deleteCount = Math.max(1, Math.ceil(sorted.length * fraction));
    for (const row of sorted.slice(0, deleteCount)) {
      if (customTestAdapter) {
        await customTestAdapter.deleteRecord(store, row.key);
      } else {
        await deleteNativeRecord(store, row.key);
      }
    }
  }
}

export const indexedDbService = {
  async get<T>(
    store: AppCacheStoreName,
    key: string,
    now = Date.now()
  ): Promise<{ value: T; freshness: 'fresh' | 'stale' | 'expired'; record: IndexedDbRecord<T> } | null> {
    if (!key) return null;
    try {
      let record: IndexedDbRecord<T> | null = null;
      if (customTestAdapter) {
        if (!customTestAdapter.isAvailable()) return null;
        record = await customTestAdapter.getRecord<T>(store, key);
      } else {
        const db = await getDb();
        if (!db) return null;
        const found = await runIdbTransaction<IndexedDbRecord<T> | undefined>(
          db,
          store,
          'readonly',
          (os) => os.get(key)
        );
        record = found || null;
      }

      if (!record || record.schemaVersion !== APP_CACHE_DB_VERSION) {
        return null;
      }

      // Touch lastAccessedAt asynchronously for LRU accuracy (best effort, non-blocking)
      const touched: IndexedDbRecord<T> = { ...record, lastAccessedAt: now };
      if (customTestAdapter) {
        void customTestAdapter.putRecord(store, touched).catch(() => {});
      } else {
        void getDb().then((db) => {
          if (db) {
            void runIdbTransaction(db, store, 'readwrite', (os) => os.put(touched)).catch(
              () => {}
            );
          }
        });
      }

      const freshness: 'fresh' | 'stale' | 'expired' =
        now <= record.staleAt ? 'fresh' : now <= record.expiresAt ? 'stale' : 'expired';
      return { value: record.value, freshness, record: touched };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err || '');
      if (isCorruptionOrVersionError(err) && !customTestAdapter) {
        corruptedRecoveries += 1;
        openDbPromise = null;
        await deleteNativeDatabase();
      }
      return null;
    }
  },

  async set<T>(
    store: AppCacheStoreName,
    key: string,
    value: T,
    options: {
      uidScope?: string;
      ttlMs: number;
      swrMs?: number;
      bytesEstimate?: number;
    },
    now = Date.now()
  ): Promise<boolean> {
    if (!key) return false;
    const sanitizedValue = sanitizeForIndexedDb(value);
    const ttlMs = Math.max(1000, options.ttlMs);
    const totalMs = Math.max(ttlMs, options.swrMs ?? ttlMs);

    const record: IndexedDbRecord<T> = {
      key,
      value: sanitizedValue,
      uidScope: options.uidScope || 'global',
      cachedAt: now,
      staleAt: now + ttlMs,
      expiresAt: now + totalMs,
      lastAccessedAt: now,
      bytesEstimate: options.bytesEstimate ?? estimateBytes(sanitizedValue),
      schemaVersion: APP_CACHE_DB_VERSION,
    };

    const attemptWrite = async (): Promise<boolean> => {
      if (customTestAdapter) {
        if (!customTestAdapter.isAvailable()) return false;
        return customTestAdapter.putRecord(store, record);
      }
      const db = await getDb();
      if (!db) return false;
      await runIdbTransaction(db, store, 'readwrite', (os) => os.put(record));
      return true;
    };

    try {
      const ok = await attemptWrite();
      if (ok) {
        await enforceStoreCaps(store);
      }
      return ok;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err || '');
      if (isQuotaError(err)) {
        await pruneOldestAcrossStores(['photos', 'historyPages'], 0.35);
        try {
          const retried = await attemptWrite();
          if (retried) {
            await enforceStoreCaps(store);
          }
          return retried;
        } catch {
          return false;
        }
      }
      if (isCorruptionOrVersionError(err) && !customTestAdapter) {
        corruptedRecoveries += 1;
        openDbPromise = null;
        await deleteNativeDatabase();
        try {
          return await attemptWrite();
        } catch {
          return false;
        }
      }
      return false;
    }
  },

  async delete(store: AppCacheStoreName, key: string): Promise<void> {
    if (!key) return;
    if (customTestAdapter) {
      await customTestAdapter.deleteRecord(store, key);
      return;
    }
    await deleteNativeRecord(store, key);
  },

  async deleteByPrefix(store: AppCacheStoreName, prefix: string): Promise<number> {
    const rows = customTestAdapter
      ? await customTestAdapter.listRecords(store)
      : await listNativeRecords(store);
    let removed = 0;
    for (const row of rows) {
      if (row.key.startsWith(prefix)) {
        if (customTestAdapter) {
          await customTestAdapter.deleteRecord(store, row.key);
        } else {
          await deleteNativeRecord(store, row.key);
        }
        removed += 1;
      }
    }
    return removed;
  },

  async clearUserScope(uid: string): Promise<void> {
    if (!uid) return;
    for (const store of ALL_CACHE_STORES) {
      if (store === 'photos') {
        // Keep device-shared immutable photoVersionId blobs bounded & reusable unless full logout clear is requested
        continue;
      }
      const rows = customTestAdapter
        ? await customTestAdapter.listRecords(store)
        : await listNativeRecords(store);
      for (const row of rows) {
        if (
          row.uidScope === uid ||
          row.key.includes(`:${uid}:`) ||
          row.key.endsWith(`:${uid}`)
        ) {
          if (customTestAdapter) {
            await customTestAdapter.deleteRecord(store, row.key);
          } else {
            await deleteNativeRecord(store, row.key);
          }
        }
      }
    }
  },

  async clearStore(store: AppCacheStoreName): Promise<void> {
    if (customTestAdapter) {
      await customTestAdapter.clearStore(store);
      return;
    }
    const db = await getDb();
    if (!db) return;
    try {
      await runIdbTransaction(db, store, 'readwrite', (os) => os.clear());
    } catch {
      // Ignore cleanup failures
    }
  },

  async clearAllAppCache(): Promise<void> {
    if (customTestAdapter) {
      await customTestAdapter.clearAll();
      return;
    }
    for (const store of ALL_CACHE_STORES) {
      await this.clearStore(store);
    }
  },

  async getStoreCount(store: AppCacheStoreName): Promise<number> {
    const rows = customTestAdapter
      ? await customTestAdapter.listRecords(store)
      : await listNativeRecords(store);
    return rows.length;
  },

  async getStorageStats(): Promise<{ totalEntries: number; totalBytesEstimate: number }> {
    let totalEntries = 0;
    let totalBytesEstimate = 0;
    for (const store of ALL_CACHE_STORES) {
      const rows = customTestAdapter
        ? await customTestAdapter.listRecords(store)
        : await listNativeRecords(store);
      totalEntries += rows.length;
      for (const row of rows) {
        totalBytesEstimate += row.bytesEstimate || 0;
      }
    }
    return { totalEntries, totalBytesEstimate };
  },

  getHealth(): IndexedDbHealth {
    return {
      available: customTestAdapter ? customTestAdapter.isAvailable() : idbAvailable,
      dbName: APP_CACHE_DB_NAME,
      schemaVersion: APP_CACHE_DB_VERSION,
      corruptedRecoveries,
      quotaEvictions,
      lastError,
    };
  },
};
