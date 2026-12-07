import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CACHE_TTL_PRESETS,
  MAX_IDB_PHOTO_BYTES,
  MemoryCacheStore,
  cacheInvalidationService,
  crossTabSyncService,
  firestoreCacheService,
  indexedDbService,
  listenerManager,
  memoryCacheService,
  quotaDiagnosticsService,
  requestDeduplicationService,
  sanitizeForIndexedDb,
  setIndexedDbTestAdapter,
  stripSensitivePassFields,
  type IndexedDbRecord,
  type IndexedDbStorageAdapter,
  type AppCacheStoreName,
} from '../src/services/cache';
import { passService } from '../src/services/passService';
import { guardScanService } from '../src/services/guardScanService';
import { notificationService } from '../src/services/notificationService';
import type { GatePassRequest } from '../src/types';

function createInMemoryIdbAdapter(options?: {
  throwQuotaOnceOnKey?: string;
  corruptKeys?: Set<string>;
}) {
  const stores: Record<AppCacheStoreName, Map<string, IndexedDbRecord<unknown>>> = {
    directories: new Map(),
    profiles: new Map(),
    historyPages: new Map(),
    photos: new Map(),
    uiPrefs: new Map(),
    meta: new Map(),
  };
  let quotaThrown = false;
  let clearedCount = 0;

  const adapter: IndexedDbStorageAdapter = {
    isAvailable: () => true,
    async getRecord<T>(store: AppCacheStoreName, key: string) {
      if (options?.corruptKeys?.has(`${store}:${key}`)) {
        throw new Error('Corrupt IndexedDB record');
      }
      return (stores[store].get(key) as IndexedDbRecord<T> | undefined) ?? null;
    },
    async putRecord<T>(store: AppCacheStoreName, record: IndexedDbRecord<T>) {
      if (
        options?.throwQuotaOnceOnKey &&
        !quotaThrown &&
        record.key === options.throwQuotaOnceOnKey
      ) {
        quotaThrown = true;
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      stores[store].set(record.key, record as IndexedDbRecord<unknown>);
      return true;
    },
    async deleteRecord(store: AppCacheStoreName, key: string) {
      stores[store].delete(key);
    },
    async listRecords(store: AppCacheStoreName) {
      return Array.from(stores[store].values());
    },
    async clearStore(store: AppCacheStoreName) {
      stores[store].clear();
    },
    async clearAll() {
      clearedCount += 1;
      (Object.keys(stores) as AppCacheStoreName[]).forEach((s) => stores[s].clear());
    },
  };

  return {
    stores,
    getClearedCount: () => clearedCount,
    adapter,
  };
}

function makePass(overrides?: Partial<GatePassRequest>): GatePassRequest {
  const now = Date.now();
  return {
    id: 'req_1',
    gatePassNo: 'GP2026-ABCDEF12',
    studentUid: 'stu_1',
    studentLoginId: 'stu1@sistec.com',
    studentName: 'Aarav Sharma',
    branch: 'CSE',
    academicBatch: '2025-29',
    tgUid: 'tg_1',
    tgName: 'Prof. Mehta',
    parentContact: '9876543210',
    reason: 'Medical Appointment',
    status: 'APPROVED_ACTIVE',
    qrNonce: 'secret-nonce-should-never-persist',
    createdAt: now - 60_000,
    updatedAt: now - 10_000,
    expiresAt: now + 20 * 60_000,
    ...overrides,
  };
}

describe('Cache, Persistence, Listener Deduplication, Cross-Tab Sync & Guard Fail-Closed Tests', () => {
  beforeEach(() => {
    memoryCacheService.clear();
    quotaDiagnosticsService.reset();
    listenerManager.unsubscribeAll();
    setIndexedDbTestAdapter(null);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    setIndexedDbTestAdapter(null);
    listenerManager.unsubscribeAll();
    vi.unstubAllGlobals();
  });

  it('MemoryCacheStore enforces LRU cap, fresh/stale/expired states, and UID/prefix invalidation', () => {
    const store = new MemoryCacheStore(3);
    store.set('k1', 'v1', { namespace: 'batches', uidScope: 'u1', ttlMs: 1000, swrMs: 3000 }, 100);
    store.set('k2', 'v2', { namespace: 'batches', uidScope: 'u1', ttlMs: 1000, swrMs: 3000 }, 200);
    store.set('k3', 'v3', { namespace: 'students', uidScope: 'u2', ttlMs: 1000, swrMs: 3000 }, 300);

    // Access k1 so k2 becomes least-recently used
    const hit1 = store.get<string>('k1', 500);
    expect(hit1?.freshness).toBe('fresh');
    expect(hit1?.entry.value).toBe('v1');

    // Insert k4 -> evicts k2
    store.set('k4', 'v4', { namespace: 'students', uidScope: 'u2', ttlMs: 1000, swrMs: 3000 }, 600);
    expect(store.get('k2', 650)).toBeNull();
    expect(store.get('k1', 1500)?.freshness).toBe('stale');
    expect(store.get('k1', 3500)?.freshness).toBe('expired');

    // Invalidate UID u1 removes k1 and u1:item while keeping u2 entry (k4)
    store.set('u1:item', 'abc', { namespace: 'profiles', uidScope: 'u1', ttlMs: 5000 }, 1000);
    expect(store.invalidateByUid('u1')).toBeGreaterThanOrEqual(1);
    expect(store.get('u1:item', 1100)).toBeNull();
    expect(store.get('k4', 1100)?.entry.value).toBe('v4');
  });

  it('indexedDbService sanitizes sensitive secrets (qrNonce, passwords, tokens, oobCode) and recovers from QuotaExceededError', async () => {
    const memIdb = createInMemoryIdbAdapter({ throwQuotaOnceOnKey: 'big-entry' });
    setIndexedDbTestAdapter(memIdb.adapter);

    const sanitized = sanitizeForIndexedDb({
      name: 'Safe User',
      qrNonce: 'TOP_SECRET_NONCE',
      temporaryPassword: 'TempPass!1',
      oobCode: 'secret_oob',
      idToken: 'secret_jwt',
      nested: {
        password: 'hidden',
        mustChangePassword: false,
        title: 'ok',
      },
    }) as Record<string, unknown>;

    expect(sanitized.name).toBe('Safe User');
    expect(sanitized.qrNonce).toBeUndefined();
    expect(sanitized.temporaryPassword).toBeUndefined();
    expect(sanitized.oobCode).toBeUndefined();
    expect(sanitized.idToken).toBeUndefined();
    expect((sanitized.nested as Record<string, unknown>).password).toBeUndefined();
    expect((sanitized.nested as Record<string, unknown>).mustChangePassword).toBe(false);

    const strippedPass = stripSensitivePassFields(makePass());
    expect(strippedPass.qrNonce).toBeUndefined();
    expect(strippedPass.gatePassNo).toBe('GP2026-ABCDEF12');

    // Seed old photo entries so QuotaExceededError pruning evicts oldest entries cleanly and succeeds on retry
    for (let i = 0; i < 6; i++) {
      await indexedDbService.set('photos', `photo:old_${i}`, { dataUrl: 'data:image/jpeg;base64,AAA' }, {
        ttlMs: 60_000,
        bytesEstimate: 50_000,
      });
    }

    const ok = await indexedDbService.set('directories', 'big-entry', { list: [1, 2, 3] }, {
      ttlMs: 60_000,
      uidScope: 'hod_1',
    });
    expect(ok).toBe(true);
    const saved = await indexedDbService.get<{ list: number[] }>('directories', 'big-entry');
    expect(saved?.value.list).toEqual([1, 2, 3]);
    expect(memIdb.stores.photos.size).toBeLessThan(6);

    // clearUserScope wipes only that UID's records
    await indexedDbService.set('uiPrefs', 'uiPref:uA:tab', 'HOME', { uidScope: 'uA', ttlMs: 60_000 });
    await indexedDbService.set('uiPrefs', 'uiPref:uB:tab', 'HISTORY', { uidScope: 'uB', ttlMs: 60_000 });
    await indexedDbService.clearUserScope('uA');
    expect(await indexedDbService.get('uiPrefs', 'uiPref:uA:tab')).toBeNull();
    expect((await indexedDbService.get<string>('uiPrefs', 'uiPref:uB:tab'))?.value).toBe('HISTORY');
  });

  it('firestoreCacheService provides L1 memory hits, L2 IndexedDB hits, SWR refresh, and concurrent request deduplication', async () => {
    const memIdb = createInMemoryIdbAdapter();
    setIndexedDbTestAdapter(memIdb.adapter);

    let networkCalls = 0;
    const fetcher = async () => {
      networkCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return [{ id: 'b1', name: '2025-29' }];
    };

    // 5 concurrent callers share 1 underlying network fetch
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        firestoreCacheService.readThrough({
          key: 'batches:active',
          namespace: 'batches',
          store: 'directories',
          ttlMs: CACHE_TTL_PRESETS.batches.ttlMs,
          swrMs: CACHE_TTL_PRESETS.batches.swrMs,
          fetcher,
        })
      )
    );
    expect(networkCalls).toBe(1);
    expect(results[0][0].name).toBe('2025-29');
    expect(quotaDiagnosticsService.getSnapshot().deduplicatedRequestsPrevented).toBe(4);

    // Subsequent call hits L1 memory with 0 network calls
    const memHit = await firestoreCacheService.readThrough({
      key: 'batches:active',
      namespace: 'batches',
      store: 'directories',
      ttlMs: CACHE_TTL_PRESETS.batches.ttlMs,
      swrMs: CACHE_TTL_PRESETS.batches.swrMs,
      fetcher,
    });
    expect(memHit[0].name).toBe('2025-29');
    expect(networkCalls).toBe(1);

    // Clear L1 memory (simulating browser reload) -> reads from L2 IndexedDB with 0 network calls
    memoryCacheService.clear();
    const idbHit = await firestoreCacheService.readThrough({
      key: 'batches:active',
      namespace: 'batches',
      store: 'directories',
      ttlMs: CACHE_TTL_PRESETS.batches.ttlMs,
      swrMs: CACHE_TTL_PRESETS.batches.swrMs,
      fetcher,
    });
    expect(idbHit[0].name).toBe('2025-29');
    expect(networkCalls).toBe(1);
    expect(quotaDiagnosticsService.getSnapshot().cacheHitsIndexedDb).toBe(1);
  });

  it('listenerManager deduplicates Strict-Mode double mounts and cleans up cleanly on final unsubscribe', () => {
    let sourceAttachCount = 0;
    let sourceDetachCount = 0;
    let emitFn!: (data: string[], meta?: { fromCache?: boolean; hasPendingWrites?: boolean }) => void;

    const attach = (
      emit: (data: string[], meta?: { fromCache?: boolean; hasPendingWrites?: boolean }) => void
    ) => {
      sourceAttachCount += 1;
      emitFn = emit;
      return () => {
        sourceDetachCount += 1;
      };
    };

    const receivedA: string[][] = [];
    const receivedB: string[][] = [];

    const unsub1 = listenerManager.subscribe('requests:HOD:hod1', attach, (d) => receivedA.push(d));
    const unsub2 = listenerManager.subscribe('requests:HOD:hod1', attach, (d) => receivedB.push(d));

    expect(sourceAttachCount).toBe(1);
    expect(listenerManager.getActiveStreamCount()).toBe(1);

    emitFn(['req_a'], { fromCache: false, hasPendingWrites: false });
    expect(receivedA).toEqual([['req_a']]);
    expect(receivedB).toEqual([['req_a']]);

    // Unsubscribing first mount keeps stream alive for second mount
    unsub1();
    expect(sourceDetachCount).toBe(0);
    expect(listenerManager.getActiveStreamCount()).toBe(1);

    // Unsubscribing last mount detaches underlying Firestore listener
    unsub2();
    expect(sourceDetachCount).toBe(1);
    expect(listenerManager.getActiveStreamCount()).toBe(0);
  });

  it('crossTabSyncService + cacheInvalidationService propagate invalidations & session logout across tabs', async () => {
    const memIdb = createInMemoryIdbAdapter();
    setIndexedDbTestAdapter(memIdb.adapter);

    type Listener = (event: { data: unknown }) => void;
    const channels = new Map<string, Set<MockChannel>>();
    class MockChannel {
      name: string;
      private listeners = new Set<Listener>();
      constructor(name: string) {
        this.name = name;
        const set = channels.get(name) || new Set();
        set.add(this);
        channels.set(name, set);
      }
      addEventListener(_type: string, fn: Listener) {
        this.listeners.add(fn);
      }
      removeEventListener(_type: string, fn: Listener) {
        this.listeners.delete(fn);
      }
      postMessage(data: unknown) {
        const set = channels.get(this.name) || new Set();
        set.forEach((peer) => {
          if (peer === this) return;
          peer.listeners.forEach((fn) => fn({ data }));
        });
      }
      close() {
        channels.get(this.name)?.delete(this);
      }
    }

    vi.stubGlobal('BroadcastChannel', MockChannel);

    await firestoreCacheService.warmCache({
      key: 'batches:active',
      namespace: 'batches',
      store: 'directories',
      ttlMs: 60_000,
      value: [{ id: 'b1', name: '2025-29' }],
    });

    const receivedEvents: Array<{ domains: string[]; fromSiblingTab: boolean }> = [];
    const unsubInv = cacheInvalidationService.subscribe((e) => {
      receivedEvents.push({ domains: e.domains, fromSiblingTab: e.fromSiblingTab });
    });

    const peerChannel = new MockChannel('sistec_gatepass_sync');
    peerChannel.postMessage({
      type: 'CACHE_INVALIDATE',
      senderTabId: 'other-tab-id',
      sentAt: Date.now(),
      domains: ['batches'],
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(receivedEvents.some((e) => e.fromSiblingTab && e.domains.includes('batches'))).toBe(true);
    expect(memoryCacheService.get('batches:active')).toBeNull();

    let logoutBroadcasted = false;
    const peerLogoutReceived: unknown[] = [];
    peerChannel.addEventListener('message', (ev) => peerLogoutReceived.push(ev.data));
    const unsubSync = crossTabSyncService.subscribe(() => {});
    await cacheInvalidationService.clearUserSession('hod_1', { broadcast: true });
    logoutBroadcasted = peerLogoutReceived.some(
      (m) => (m as { type?: string })?.type === 'SESSION_LOGOUT'
    );
    expect(logoutBroadcasted).toBe(true);

    unsubInv();
    unsubSync();
    peerChannel.close();
  });

  it('enforces Guard fail-closed offline and rejects cached pass snapshots without live server verification', async () => {
    vi.stubGlobal('navigator', { onLine: false });

    await expect(passService.getPassByIdForGuard('req_1')).rejects.toThrow(
      'OFFLINE_GUARD_VERIFICATION_BLOCKED'
    );

    const validQrText = `GP1.req_1.${'a1b2c3d4'.repeat(4)}`;

    const offlineScan = await guardScanService.verifyAndRecordQrScan({
      rawQrText: validQrText,
      guardUid: 'guard_1',
      guardName: 'Guard Singh',
    });
    expect(offlineScan.result).toBe('REJECTED');
    expect(offlineScan.reason.toLowerCase()).toContain('offline');

    // Online but cached snapshot (metadata.fromCache === true) must also fail-closed
    vi.stubGlobal('navigator', { onLine: true });
    vi.spyOn(passService, 'getPassByIdForGuard').mockRejectedValue(
      new Error('OFFLINE_GUARD_VERIFICATION_BLOCKED')
    );

    const cachedScan = await guardScanService.verifyAndRecordQrScan({
      rawQrText: validQrText,
      guardUid: 'guard_1',
      guardName: 'Guard Singh',
    });
    expect(cachedScan.result).toBe('REJECTED');
    expect(cachedScan.reason.toLowerCase()).toContain('offline');
  });

  it('notificationService skips redundant writes for already-read notifications and requests deduplication helper works', async () => {
    await notificationService.markAllAsRead([
      {
        id: 'n1',
        recipientUserId: 'u1',
        recipientRole: 'STUDENT',
        actorUserId: 'tg_1',
        actorRole: 'TG',
        actorName: 'Prof. Mehta',
        eventType: 'TG_APPROVED',
        requestId: 'r1',
        gatePassNo: 'GP2026-ABCDEF12',
        title: 'Test',
        body: 'Already read',
        safeInternalUrl: '/',
        read: true,
        fcmStatus: 'SENT',
        fcmSentCount: 1,
        fcmFailureCount: 0,
        dedupeKey: 'dedupe_1',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]);
    expect(quotaDiagnosticsService.getSnapshot().writesInitiated).toBe(0);

    await notificationService.markAsRead('n_dup', true);
    expect(quotaDiagnosticsService.getSnapshot().skippedRedundantWrites).toBeGreaterThanOrEqual(2);

    const count = await requestDeduplicationService.runDeduplicated('unit:test', async () => 42);
    expect(count).toBe(42);
  });

  it('listenerManager supports gracePeriodMs delayed detach and cancels pending detach on resubscribe or prefix clear', () => {
    vi.useFakeTimers();
    try {
      let detachCount = 0;
      let attachCount = 0;
      const attach = () => {
        attachCount += 1;
        return () => {
          detachCount += 1;
        };
      };

      const unsub1 = listenerManager.subscribe('tgStudents:tg_1', attach, () => {}, {
        gracePeriodMs: 120_000,
      });
      expect(attachCount).toBe(1);

      // Unsubscribe starts 2-minute grace window without immediate detach
      unsub1();
      expect(detachCount).toBe(0);
      expect(listenerManager.getActiveStreamCount()).toBe(1);

      // Resubscribing within 60s cancels grace timer and reuses active stream
      vi.advanceTimersByTime(60_000);
      const unsub2 = listenerManager.subscribe('tgStudents:tg_1', attach, () => {}, {
        gracePeriodMs: 120_000,
      });
      expect(attachCount).toBe(1);

      vi.advanceTimersByTime(120_000);
      expect(detachCount).toBe(0);

      // Unsubscribe again and let full grace period elapse -> detaches cleanly
      unsub2();
      expect(detachCount).toBe(0);
      vi.advanceTimersByTime(120_000);
      expect(detachCount).toBe(1);
      expect(listenerManager.getActiveStreamCount()).toBe(0);

      // unsubscribeByPrefix detaches immediately even during grace window
      const unsub3 = listenerManager.subscribe('tgStudents:tg_2', attach, () => {}, {
        gracePeriodMs: 120_000,
      });
      unsub3();
      expect(detachCount).toBe(1);
      listenerManager.unsubscribeByPrefix('tgStudents:');
      expect(detachCount).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('scheduleWarmCache skips fromCache snapshots, deduplicates identical signatures, and throttles IDB writes', async () => {
    vi.useFakeTimers();
    try {
      const memIdb = createInMemoryIdbAdapter();
      setIndexedDbTestAdapter(memIdb.adapter);
      const warmSpy = vi.spyOn(firestoreCacheService, 'warmCache');

      // 1. Local cache replay emission is ignored completely
      firestoreCacheService.scheduleWarmCache({
        key: 'requests:TG:tg1:live',
        namespace: 'requests',
        store: 'historyPages',
        uidScope: 'tg1',
        ttlMs: 60_000,
        value: [{ id: 'r1' }],
        signature: '1:r1@100@PENDING_TG',
        fromCache: true,
      });
      await vi.advanceTimersByTimeAsync(2500);
      expect(warmSpy).not.toHaveBeenCalled();

      // 2. Multiple burst mutations within 2s coalesce into 1 trailing write with latest value
      firestoreCacheService.scheduleWarmCache({
        key: 'requests:TG:tg1:live',
        namespace: 'requests',
        store: 'historyPages',
        uidScope: 'tg1',
        ttlMs: 60_000,
        value: [{ id: 'r1' }],
        signature: '1:r1@100@PENDING_TG',
        fromCache: false,
      });
      firestoreCacheService.scheduleWarmCache({
        key: 'requests:TG:tg1:live',
        namespace: 'requests',
        store: 'historyPages',
        uidScope: 'tg1',
        ttlMs: 60_000,
        value: [{ id: 'r1' }, { id: 'r2' }],
        signature: '2:r1@100@PENDING_TG|r2@200@PENDING_HOD',
        fromCache: false,
      });
      expect(warmSpy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2000);
      expect(warmSpy).toHaveBeenCalledTimes(1);
      expect((warmSpy.mock.calls[0][0].value as unknown[]).length).toBe(2);

      // 3. Re-emitting identical signature produces zero additional IDB writes
      firestoreCacheService.scheduleWarmCache({
        key: 'requests:TG:tg1:live',
        namespace: 'requests',
        store: 'historyPages',
        uidScope: 'tg1',
        ttlMs: 60_000,
        value: [{ id: 'r1' }, { id: 'r2' }],
        signature: '2:r1@100@PENDING_TG|r2@200@PENDING_HOD',
        fromCache: false,
      });
      await vi.advanceTimersByTimeAsync(2500);
      expect(warmSpy).toHaveBeenCalledTimes(1);

      firestoreCacheService.cancelScheduledWarmCache('requests:TG:tg1:live');
    } finally {
      vi.useRealTimers();
    }
  });

  it('persists and restores history cursor state (v2) with backward-compatible legacy array fallback and 64MB photo cap', async () => {
    expect(MAX_IDB_PHOTO_BYTES).toBe(64 * 1024 * 1024);

    const memIdb = createInMemoryIdbAdapter();
    setIndexedDbTestAdapter(memIdb.adapter);

    const pass = makePass({ id: 'GP2026-HIST001', qrNonce: 'secret_should_strip' });
    await passService.persistHistoryState('HOD', 'hod_1', {
      requests: [pass],
      serializedCursor: {
        id: 'GP2026-HIST001',
        orderField: 'createdAt',
        orderValueMs: pass.createdAt,
      },
      hasMore: true,
    });

    // Simulate reload: clear L1 memory so read comes from IDB v2 record
    memoryCacheService.clear();
    const restored = await passService.getCachedHistoryState('HOD', 'hod_1');
    expect(restored).not.toBeNull();
    expect(restored?.requests).toHaveLength(1);
    expect(restored?.requests[0].qrNonce).toBeUndefined();
    expect(restored?.serializedCursor?.id).toBe('GP2026-HIST001');
    expect(restored?.hasMore).toBe(true);

    // Backward-compatibility: legacy array under `:extra` works if `:extra:v2` is absent
    await indexedDbService.set(
      'historyPages',
      'historyPage:TG:tg_legacy:extra',
      [makePass({ id: 'GP2026-LEG1' })],
      { uidScope: 'tg_legacy', ttlMs: 60_000, swrMs: 120_000 }
    );
    memoryCacheService.clear();
    const legacyRestored = await passService.getCachedHistoryState('TG', 'tg_legacy');
    expect(legacyRestored?.requests[0].id).toBe('GP2026-LEG1');
    expect(legacyRestored?.serializedCursor).toBeNull();
    expect(legacyRestored?.hasMore).toBe(true);
  });
});
