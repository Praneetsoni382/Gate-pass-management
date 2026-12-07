import { isBrowserOnline, isResourceExhaustedActive } from '../../firebase';
import { memoryCacheService } from './memoryCacheService';
import { indexedDbService, type AppCacheStoreName } from './indexedDbService';
import { requestDeduplicationService } from './requestDeduplicationService';
import { quotaDiagnosticsService } from './quotaDiagnosticsService';

export const CACHE_TTL_PRESETS = {
  batches: { ttlMs: 10 * 60 * 1000, swrMs: 6 * 60 * 60 * 1000 }, // 10m fresh, 6h SWR
  tgDirectory: { ttlMs: 5 * 60 * 1000, swrMs: 4 * 60 * 60 * 1000 }, // 5m fresh, 4h SWR
  directoryPage: { ttlMs: 2 * 60 * 1000, swrMs: 30 * 60 * 1000 }, // 2m fresh, 30m SWR
  hodCounts: { ttlMs: 60 * 1000, swrMs: 15 * 60 * 1000 }, // 1m fresh, 15m SWR
  historyPage: { ttlMs: 3 * 60 * 1000, swrMs: 60 * 60 * 1000 }, // 3m fresh, 1h SWR
  profile: { ttlMs: 5 * 60 * 1000, swrMs: 12 * 60 * 60 * 1000 }, // 5m fresh, 12h SWR
  recoveryStatus: { ttlMs: 15 * 60 * 1000, swrMs: 60 * 60 * 1000 }, // 15m fresh, 1h SWR
  uiPref: { ttlMs: 30 * 24 * 60 * 60 * 1000, swrMs: 30 * 24 * 60 * 60 * 1000 },
} as const;

export interface SerializableQueryCursor {
  id: string;
  orderField?: string;
  orderValueMs?: number;
  orderValueStr?: string;
}

export interface ReadThroughOptions<T> {
  key: string;
  namespace: string;
  store: AppCacheStoreName;
  uidScope?: string;
  ttlMs: number;
  swrMs?: number;
  forceRefresh?: boolean;
  estimatedReadDocs?: number;
  resolveEstimatedReadDocs?: (freshValue: T) => number;
  fetcher: () => Promise<T>;
  sanitizeForPersistence?: (value: T) => T;
  onBackgroundRefresh?: (freshValue: T) => void;
}

const backgroundRefreshesInFlight = new Set<string>();
const throttledWarmTimers = new Map<string, ReturnType<typeof setTimeout>>();
const throttledWarmPending = new Map<
  string,
  {
    options: {
      key: string;
      namespace: string;
      store: AppCacheStoreName;
      uidScope?: string;
      ttlMs: number;
      swrMs?: number;
      value: unknown;
      sanitizeForPersistence?: (value: unknown) => unknown;
    };
    signature: string;
  }
>();
const throttledWarmLastSignature = new Map<string, string>();

export const firestoreCacheService = {
  async readThrough<T>(options: ReadThroughOptions<T>): Promise<T> {
    const {
      key,
      namespace,
      store,
      uidScope = 'global',
      ttlMs,
      swrMs = ttlMs,
      forceRefresh = false,
      estimatedReadDocs = 1,
      resolveEstimatedReadDocs,
      fetcher,
      sanitizeForPersistence,
      onBackgroundRefresh,
    } = options;

    const now = Date.now();
    const toPersistable = (val: T): T =>
      sanitizeForPersistence ? sanitizeForPersistence(val) : val;

    const persistValue = async (val: T): Promise<void> => {
      const safeVal = toPersistable(val);
      memoryCacheService.set(key, val, { namespace, uidScope, ttlMs, swrMs });
      await indexedDbService.set(store, key, safeVal, { uidScope, ttlMs, swrMs });
    };

    const scheduleBackgroundRevalidation = () => {
      if (
        !isBrowserOnline() ||
        isResourceExhaustedActive() ||
        backgroundRefreshesInFlight.has(key)
      ) {
        return;
      }
      backgroundRefreshesInFlight.add(key);
      void requestDeduplicationService
        .runDeduplicated(`bg:${key}`, async () => {
          if (!resolveEstimatedReadDocs) {
            quotaDiagnosticsService.recordCacheMissAndRead(`swr:${key}`, estimatedReadDocs);
          }
          const fresh = await fetcher();
          if (resolveEstimatedReadDocs) {
            quotaDiagnosticsService.recordCacheMissAndRead(
              `swr:${key}`,
              Math.max(1, resolveEstimatedReadDocs(fresh))
            );
          }
          await persistValue(fresh);
          onBackgroundRefresh?.(fresh);
          return fresh;
        })
        .catch(() => {
          // Non-blocking background refresh failure keeps stale data active
        })
        .finally(() => {
          backgroundRefreshesInFlight.delete(key);
        });
    };

    if (!forceRefresh) {
      // L1: Memory LRU
      const memHit = memoryCacheService.get<T>(key, now);
      if (memHit && memHit.freshness !== 'expired') {
        quotaDiagnosticsService.recordMemoryHit(key);
        if (memHit.freshness === 'stale') {
          scheduleBackgroundRevalidation();
        }
        return memHit.entry.value;
      }

      // L2: Persistent IndexedDB
      const idbHit = await indexedDbService.get<T>(store, key, now);
      if (idbHit && idbHit.freshness !== 'expired') {
        quotaDiagnosticsService.recordIndexedDbHit(key);
        memoryCacheService.set(key, idbHit.value, {
          namespace,
          uidScope,
          ttlMs,
          swrMs,
        });
        if (idbHit.freshness === 'stale') {
          scheduleBackgroundRevalidation();
        }
        return idbHit.value;
      }

      // If offline or quota-exhausted, serve even expired cached data rather than failing blank
      if ((!isBrowserOnline() || isResourceExhaustedActive()) && (memHit || idbHit)) {
        const fallbackValue = memHit ? memHit.entry.value : idbHit!.value;
        quotaDiagnosticsService.recordIndexedDbHit(`offline-fallback:${key}`);
        return fallbackValue;
      }
    }

    // L3: Deduplicated Network Fetch
    try {
      return await requestDeduplicationService.runDeduplicated(key, async () => {
        if (!resolveEstimatedReadDocs) {
          quotaDiagnosticsService.recordCacheMissAndRead(key, estimatedReadDocs);
        }
        const fresh = await fetcher();
        if (resolveEstimatedReadDocs) {
          quotaDiagnosticsService.recordCacheMissAndRead(
            key,
            Math.max(1, resolveEstimatedReadDocs(fresh))
          );
        }
        await persistValue(fresh);
        return fresh;
      });
    } catch (err) {
      quotaDiagnosticsService.recordError(`fetch:${key}`);
      // Graceful offline/network fallback to any cached snapshot
      const memFallback = memoryCacheService.get<T>(key, now);
      if (memFallback) return memFallback.entry.value;
      const idbFallback = await indexedDbService.get<T>(store, key, now);
      if (idbFallback) return idbFallback.value;
      throw err;
    }
  },

  async warmCache<T>(options: {
    key: string;
    namespace: string;
    store: AppCacheStoreName;
    uidScope?: string;
    ttlMs: number;
    swrMs?: number;
    value: T;
    sanitizeForPersistence?: (value: T) => T;
  }): Promise<void> {
    const safeForIdb = options.sanitizeForPersistence
      ? options.sanitizeForPersistence(options.value)
      : options.value;
    memoryCacheService.set(options.key, options.value, {
      namespace: options.namespace,
      uidScope: options.uidScope || 'global',
      ttlMs: options.ttlMs,
      swrMs: options.swrMs ?? options.ttlMs,
    });
    await indexedDbService.set(options.store, options.key, safeForIdb, {
      uidScope: options.uidScope || 'global',
      ttlMs: options.ttlMs,
      swrMs: options.swrMs ?? options.ttlMs,
    });
  },

  scheduleWarmCache<T>(options: {
    key: string;
    namespace: string;
    store: AppCacheStoreName;
    uidScope?: string;
    ttlMs: number;
    swrMs?: number;
    value: T;
    signature: string;
    fromCache?: boolean;
    throttleMs?: number;
    sanitizeForPersistence?: (value: T) => T;
  }): void {
    if (options.fromCache) {
      return;
    }
    const { key, signature, throttleMs = 2000 } = options;
    if (
      throttledWarmLastSignature.get(key) === signature &&
      !throttledWarmPending.has(key)
    ) {
      return;
    }
    if (throttledWarmPending.get(key)?.signature === signature) {
      return;
    }

    throttledWarmPending.set(key, {
      signature,
      options: options as unknown as {
        key: string;
        namespace: string;
        store: AppCacheStoreName;
        uidScope?: string;
        ttlMs: number;
        swrMs?: number;
        value: unknown;
        sanitizeForPersistence?: (value: unknown) => unknown;
      },
    });

    if (!throttledWarmTimers.has(key)) {
      const timer = setTimeout(() => {
        throttledWarmTimers.delete(key);
        const pending = throttledWarmPending.get(key);
        throttledWarmPending.delete(key);
        if (!pending) return;
        throttledWarmLastSignature.set(key, pending.signature);
        void firestoreCacheService.warmCache(pending.options).catch(() => {});
      }, Math.max(0, throttleMs));
      throttledWarmTimers.set(key, timer);
    }
  },

  cancelScheduledWarmCache(key: string): void {
    const timer = throttledWarmTimers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      throttledWarmTimers.delete(key);
    }
    throttledWarmPending.delete(key);
  },

  async readWarmOnly<T>(
    store: AppCacheStoreName,
    key: string
  ): Promise<T | null> {
    const now = Date.now();
    const memHit = memoryCacheService.get<T>(key, now);
    if (memHit && memHit.freshness !== 'expired') {
      quotaDiagnosticsService.recordMemoryHit(key);
      return memHit.entry.value;
    }
    const idbHit = await indexedDbService.get<T>(store, key, now);
    if (idbHit && idbHit.freshness !== 'expired') {
      quotaDiagnosticsService.recordIndexedDbHit(key);
      memoryCacheService.set(key, idbHit.value, {
        namespace: store,
        uidScope: idbHit.record.uidScope,
        ttlMs: Math.max(1000, idbHit.record.staleAt - now),
        swrMs: Math.max(1000, idbHit.record.expiresAt - now),
      });
      return idbHit.value;
    }
    return null;
  },

  async getUiPref<T>(uid: string, prefKey: string, fallback: T): Promise<T> {
    if (!uid || !prefKey) return fallback;
    const key = `uiPref:${uid}:${prefKey}`;
    const cached = await this.readWarmOnly<T>('uiPrefs', key);
    return cached !== null ? cached : fallback;
  },

  async setUiPref<T>(uid: string, prefKey: string, value: T): Promise<void> {
    if (!uid || !prefKey) return;
    const key = `uiPref:${uid}:${prefKey}`;
    await this.warmCache({
      key,
      namespace: 'uiPrefs',
      store: 'uiPrefs',
      uidScope: uid,
      ttlMs: CACHE_TTL_PRESETS.uiPref.ttlMs,
      swrMs: CACHE_TTL_PRESETS.uiPref.swrMs,
      value,
    });
  },
};
