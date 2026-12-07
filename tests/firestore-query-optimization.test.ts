import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetDocs = vi.fn();
const mockGetDoc = vi.fn();
const mockGetCountFromServer = vi.fn();
const mockOnSnapshot = vi.fn();
const mockQuery = vi.fn((...args: unknown[]) => ({ type: 'query', args }));
const mockWhere = vi.fn((field: string, op: string, value: unknown) => ({
  type: 'where',
  field,
  op,
  value,
}));
const mockOrderBy = vi.fn((field: string, dir = 'asc') => ({
  type: 'orderBy',
  field,
  dir,
}));
const mockStartAfter = vi.fn((...values: unknown[]) => ({
  type: 'startAfter',
  values,
}));
const mockLimit = vi.fn((n: number) => ({ type: 'limit', n }));
const mockDocumentId = vi.fn(() => '__name__');

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    collection: (_db: unknown, name: string) => ({ type: 'collection', name }),
    doc: (_db: unknown, col: string, id: string) => ({ type: 'doc', col, id }),
    query: (...args: unknown[]) => mockQuery(...args),
    where: (field: string, op: string, value: unknown) => mockWhere(field, op, value),
    orderBy: (field: string, dir?: string) => mockOrderBy(field, dir),
    startAfter: (...values: unknown[]) => mockStartAfter(...values),
    limit: (n: number) => mockLimit(n),
    documentId: () => mockDocumentId(),
    getDocs: (...args: unknown[]) => mockGetDocs(...args),
    getDoc: (...args: unknown[]) => mockGetDoc(...args),
    getCountFromServer: (...args: unknown[]) => mockGetCountFromServer(...args),
    onSnapshot: (...args: unknown[]) => mockOnSnapshot(...args),
  };
});

import type {
  AppCacheStoreName,
  IndexedDbRecord,
  IndexedDbStorageAdapter,
} from '../src/services/cache';
import { Timestamp } from 'firebase/firestore';

function createMemoryIdb(): IndexedDbStorageAdapter {
  const stores: Record<AppCacheStoreName, Map<string, IndexedDbRecord<unknown>>> = {
    directories: new Map(),
    profiles: new Map(),
    historyPages: new Map(),
    photos: new Map(),
    uiPrefs: new Map(),
    meta: new Map(),
  };

  return {
    isAvailable: () => true,
    async getRecord<T>(store: AppCacheStoreName, key: string) {
      return (stores[store].get(key) as IndexedDbRecord<T> | undefined) ?? null;
    },
    async putRecord<T>(store: AppCacheStoreName, record: IndexedDbRecord<T>) {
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
      (Object.keys(stores) as AppCacheStoreName[]).forEach((s) => stores[s].clear());
    },
  };
}

function makeFakeDoc(id: string, data: Record<string, unknown>) {
  return {
    id,
    data: () => data,
    exists: () => true,
  };
}

async function flushMicrotasks() {
  await new Promise((r) => setTimeout(r, 20));
}

async function loadFreshServices(sharedIdb: IndexedDbStorageAdapter) {
  vi.resetModules();
  const cache = await import('../src/services/cache');
  cache.setIndexedDbTestAdapter(sharedIdb);
  cache.memoryCacheService.clear();
  cache.quotaDiagnosticsService.reset();
  cache.listenerManager.unsubscribeAll();
  const [{ authService }, { passService }] = await Promise.all([
    import('../src/services/authService'),
    import('../src/services/passService'),
  ]);
  return { cache, authService, passService };
}

describe('Firestore Query & Cursor Optimization (Persisted Load More, Roster IDB, Bounded HOD Streams)', () => {
  let sharedIdb: IndexedDbStorageAdapter;

  beforeEach(() => {
    sharedIdb = createMemoryIdb();
    mockGetDocs.mockReset();
    mockGetDocs.mockResolvedValue({ docs: [], empty: true });
    mockGetDoc.mockReset();
    mockGetCountFromServer.mockReset();
    mockOnSnapshot.mockReset();
    mockQuery.mockClear();
    mockWhere.mockClear();
    mockOrderBy.mockClear();
    mockStartAfter.mockClear();
    mockLimit.mockClear();
  });

  afterEach(async () => {
    await sharedIdb.clearAll();
  });

  it('Task 1: Load More on Students/TGs/Guards resumes via persisted serializedCursor after reload without refetching page 1 or extra getDoc reads', async () => {
    let { authService } = await loadFreshServices(sharedIdb);

    // 1. Cold load page 1 for Students -> fetches users page 1
    const page1UserDocs = Array.from({ length: 10 }, (_, idx) =>
      makeFakeDoc(`stu_u_${String(idx).padStart(2, '0')}`, {
        uid: `stu_u_${String(idx).padStart(2, '0')}`,
        role: 'STUDENT',
        displayName: `Student ${idx}`,
        loginId: `s${idx}@sistec.ac.in`,
        accountStatus: 'ACTIVE',
      })
    );
    mockGetDocs.mockResolvedValueOnce({ docs: page1UserDocs, empty: false });

    const page1Cold = await authService.fetchStudentsPageForHOD({
      batchId: 'ALL',
      pageSize: 10,
      cursor: null,
    });
    expect(page1Cold.users).toHaveLength(10);
    expect(page1Cold.serializedCursor).toEqual({ id: 'stu_u_09' });
    await flushMicrotasks();

    // 2. Simulate full browser reload: fresh module singletons, same IndexedDB adapter
    ({ authService } = await loadFreshServices(sharedIdb));
    mockGetDocs.mockClear();
    mockStartAfter.mockClear();
    mockOrderBy.mockClear();

    // Opening Students reads page 1 purely from IDB (0 Firestore reads!) and preserves serializedCursor
    const page1Warm = await authService.fetchStudentsPageForHOD({
      batchId: 'ALL',
      pageSize: 10,
      cursor: null,
    });
    expect(page1Warm.users).toHaveLength(10);
    expect(page1Warm.serializedCursor).toEqual({ id: 'stu_u_09' });
    expect(mockGetDocs).toHaveBeenCalledTimes(0);

    // 3. Clicking Load More passes serializedCursor -> queries ONLY page 2 via orderBy(documentId()) + startAfter(id), 0 extra getDoc
    mockGetDocs.mockResolvedValueOnce({
      docs: [
        makeFakeDoc('stu_u_10', {
          uid: 'stu_u_10',
          role: 'STUDENT',
          displayName: 'Student 10',
          loginId: 's10@sistec.ac.in',
          accountStatus: 'ACTIVE',
        }),
      ],
      empty: false,
    });
    const page2 = await authService.fetchStudentsPageForHOD({
      batchId: 'ALL',
      pageSize: 10,
      cursor: page1Warm.serializedCursor,
    });
    expect(page2.users).toHaveLength(11);
    expect(page2.users.some((u) => u.uid === 'stu_u_10')).toBe(true);
    expect(page2.hasMore).toBe(false);
    expect(mockGetDoc).toHaveBeenCalledTimes(0);
    expect(mockStartAfter).toHaveBeenCalledWith('stu_u_09');
    expect(mockOrderBy).toHaveBeenCalledWith('__name__', undefined);

    // Verify TG page 1 persists & Load More resumes via serializedCursor with 0 getDoc reads
    mockGetDocs.mockResolvedValueOnce({
      docs: Array.from({ length: 10 }, (_, idx) =>
        makeFakeDoc(`tg_u_${idx}`, {
          uid: `tg_u_${idx}`,
          role: 'TG',
          displayName: `TG ${idx}`,
          loginId: `tg${idx}@sistec.ac.in`,
          accountStatus: 'ACTIVE',
        })
      ),
      empty: false,
    });
    const tgPage1 = await authService.fetchTGsPageForHOD({ pageSize: 10, cursor: null });
    await flushMicrotasks();

    ({ authService } = await loadFreshServices(sharedIdb));
    mockGetDocs.mockClear();

    const tgPage1Warm = await authService.fetchTGsPageForHOD({ pageSize: 10, cursor: null });
    expect(tgPage1Warm.serializedCursor).toEqual(tgPage1.serializedCursor);
    expect(mockGetDocs).toHaveBeenCalledTimes(0);

    mockGetDocs.mockResolvedValueOnce({
      docs: [
        makeFakeDoc('tg_u_next', {
          uid: 'tg_u_next',
          role: 'TG',
          displayName: 'TG Next',
          loginId: 'tgn@sistec.ac.in',
          accountStatus: 'ACTIVE',
        }),
      ],
      empty: false,
    });
    const tgPage2 = await authService.fetchTGsPageForHOD({
      pageSize: 10,
      cursor: tgPage1Warm.serializedCursor,
    });
    expect(tgPage2.users).toHaveLength(11);
    expect(tgPage2.users.some((u) => u.uid === 'tg_u_next')).toBe(true);
    expect(mockGetDoc).toHaveBeenCalledTimes(0);

    // Verify Guard page 1 persists & Load More resumes via serializedCursor with 0 getDoc reads
    mockGetDocs.mockResolvedValueOnce({
      docs: Array.from({ length: 10 }, (_, idx) =>
        makeFakeDoc(`guard_u_${idx}`, {
          uid: `guard_u_${idx}`,
          role: 'GUARD',
          displayName: `Guard ${idx}`,
          loginId: `g${idx}@sistec.ac.in`,
          accountStatus: 'ACTIVE',
        })
      ),
      empty: false,
    });
    await authService.fetchGuardsPageForHOD({ pageSize: 10, cursor: null });
    await flushMicrotasks();

    ({ authService } = await loadFreshServices(sharedIdb));
    mockGetDocs.mockClear();

    const guardWarm = await authService.fetchGuardsPageForHOD({ pageSize: 10, cursor: null });
    expect(guardWarm.serializedCursor).toEqual({ id: 'guard_u_9' });
    expect(mockGetDocs).toHaveBeenCalledTimes(0);

    mockGetDocs.mockResolvedValueOnce({ docs: [], empty: true });
    await authService.fetchGuardsPageForHOD({ pageSize: 10, cursor: guardWarm.serializedCursor });
    expect(mockGetDocs).toHaveBeenCalledTimes(1);
    expect(mockGetDoc).toHaveBeenCalledTimes(0);
  });

  it('Task 2: searchStudentsForHOD persists minimal roster in IndexedDB and serves subsequent sessions without re-reading invites', async () => {
    let { authService } = await loadFreshServices(sharedIdb);

    mockGetDocs.mockResolvedValueOnce({
      docs: [
        makeFakeDoc('inv_1', {
          role: 'STUDENT',
          displayName: 'Aarav Sharma',
          loginId: '0187CS251001@sistec.ac.in',
          branch: 'CSE',
          batchId: 'b1',
          batchName: '2025-29',
          claimedByUid: 'stu_1',
          unusedExtraField: 'ignored',
        }),
        makeFakeDoc('inv_2', {
          role: 'STUDENT',
          displayName: 'Diya Patel',
          loginId: '0187CS251002@sistec.ac.in',
          branch: 'CSE',
          batchId: 'b1',
          batchName: '2025-29',
        }),
      ],
      empty: false,
    });

    const firstSearch = await authService.searchStudentsForHOD({
      term: 'aarav',
      batchId: 'ALL',
    });
    expect(firstSearch.invites).toHaveLength(1);
    expect(firstSearch.invites[0].displayName).toBe('Aarav Sharma');
    expect(mockGetDocs.mock.calls.length).toBeGreaterThanOrEqual(1);
    await flushMicrotasks();

    // Simulate reload: fresh module singletons -> IDB roster hit skips invite collection read
    ({ authService } = await loadFreshServices(sharedIdb));
    mockGetDocs.mockClear();

    const secondSearch = await authService.searchStudentsForHOD({
      term: 'diya',
      batchId: 'ALL',
    });
    expect(secondSearch.invites).toHaveLength(1);
    expect(secondSearch.invites[0].id).toBe('inv_2');
    // Unclaimed matching student needs 0 extra doc reads; roster itself came from IDB (0 reads)
    expect(mockGetDocs).toHaveBeenCalledTimes(0);
  });

  it('Task 4: HOD subscribeRequests splits into bounded pending/approvedActive/recent queries and reconcileStaleHodActivePasses uses bounded cutoff query', async () => {
    const { passService } = await loadFreshServices(sharedIdb);

    mockOnSnapshot.mockImplementation((_q, onNext) => {
      onNext({
        docs: [],
        metadata: { fromCache: false, hasPendingWrites: false },
      });
      return () => {};
    });

    const unsub = passService.subscribeRequests('hod_1', 'HOD', () => {});
    expect(mockOnSnapshot).toHaveBeenCalledTimes(3);

    // Verify all 3 HOD listener queries are bounded with limits 200, 100, and 25
    const limits = mockLimit.mock.calls.map((c) => c[0]);
    expect(limits).toContain(200);
    expect(limits).toContain(100);
    expect(limits).toContain(25);
    expect(mockWhere.mock.calls.some((c) => c[0] === 'status' && c[1] === 'in')).toBe(true);
    expect(
      mockWhere.mock.calls.some(
        (c) => c[0] === 'passActivatedAt' && c[1] === '>=' && c[2] instanceof Timestamp
      )
    ).toBe(true);

    unsub();

    // Verify stale sweep query bounds passActivatedAt < cutoff with limit(25)
    mockWhere.mockClear();
    mockLimit.mockClear();
    mockGetDocs.mockResolvedValueOnce({ docs: [], empty: true });

    const swept = await passService.reconcileStaleHodActivePasses({
      hodUid: 'hod_1',
      hodName: 'Dr. Vivek Sharma (HOD)',
    });
    expect(swept).toEqual({ expiredIds: [], failedIds: [] });
    expect(mockWhere).toHaveBeenCalledWith('status', '==', 'APPROVED_ACTIVE');
    expect(
      mockWhere.mock.calls.some(
        (c) => c[0] === 'passActivatedAt' && c[1] === '<' && c[2] instanceof Timestamp
      )
    ).toBe(true);
    expect(mockLimit).toHaveBeenCalledWith(25);
  });

  it('Follow-up Task 1: TG student count falls back to cached getCountFromServer when warm list is empty and clears on studentProfiles/students invalidation', async () => {
    let { cache, authService } = await loadFreshServices(sharedIdb);

    // 1. Warm list empty -> uses fetchTgAssignedStudentCount (1 getCountFromServer read)
    const warmEmpty = await authService.getWarmStudentsForTG('tg_42');
    expect(warmEmpty).toEqual([]);

    mockGetCountFromServer.mockResolvedValueOnce({ data: () => ({ count: 19 }) });
    const count1 = await authService.fetchTgAssignedStudentCount('tg_42');
    expect(count1).toBe(19);
    expect(mockGetCountFromServer).toHaveBeenCalledTimes(1);
    expect(mockWhere).toHaveBeenCalledWith('assignedTgUid', '==', 'tg_42');
    await flushMicrotasks();

    // 2. Reload -> count served from IDB `directories` (`tgStudentCount:tg_42`) with 0 server reads
    ({ cache, authService } = await loadFreshServices(sharedIdb));
    mockGetCountFromServer.mockClear();
    const countWarm = await authService.fetchTgAssignedStudentCount('tg_42');
    expect(countWarm).toBe(19);
    expect(mockGetCountFromServer).toHaveBeenCalledTimes(0);

    // 3. Invalidating 'studentProfiles' clears tgStudentCount:tg_42 so next fetch hits getCountFromServer
    await cache.cacheInvalidationService.invalidate('studentProfiles');
    mockGetCountFromServer.mockResolvedValueOnce({ data: () => ({ count: 21 }) });
    const countAfterStudentProfilesInv = await authService.fetchTgAssignedStudentCount('tg_42');
    expect(countAfterStudentProfilesInv).toBe(21);
    expect(mockGetCountFromServer).toHaveBeenCalledTimes(1);

    // 4. Invalidating 'students' also clears tgStudentCount:tg_42
    await cache.cacheInvalidationService.invalidate('students');
    mockGetCountFromServer.mockResolvedValueOnce({ data: () => ({ count: 22 }) });
    const countAfterStudentsInv = await authService.fetchTgAssignedStudentCount('tg_42');
    expect(countAfterStudentsInv).toBe(22);
    expect(mockGetCountFromServer).toHaveBeenCalledTimes(2);

    // 5. When warm IDB student list IS present, getWarmStudentsForTG resolves non-empty (App skips getCountFromServer)
    await cache.firestoreCacheService.warmCache({
      key: 'studentProfiles:tg:tg_42',
      namespace: 'studentProfiles',
      store: 'profiles',
      uidScope: 'tg_42',
      ttlMs: 60_000,
      value: [{ uid: 's1', fullName: 'S1' }, { uid: 's2', fullName: 'S2' }],
    });
    mockGetCountFromServer.mockClear();
    const warmPresent = await authService.getWarmStudentsForTG('tg_42');
    expect(warmPresent).toHaveLength(2);
    const effectiveCount = warmPresent.length > 0 ? warmPresent.length : await authService.fetchTgAssignedStudentCount('tg_42');
    expect(effectiveCount).toBe(2);
    expect(mockGetCountFromServer).toHaveBeenCalledTimes(0);
  });

  it('Follow-up Task 2: HOD 3-hour active window and stale sweep cutoff use getEstimatedServerNow() instead of raw Date.now()', async () => {
    const { passService } = await loadFreshServices(sharedIdb);
    const serverTime = await import('../src/utils/serverTime');
    serverTime.resetServerTimeSyncForTests();

    // Shift estimated server time +6 hours ahead of local Date.now()
    const beforeMs = Date.now();
    const shiftMs = 6 * 60 * 60 * 1000;
    serverTime.recordServerClockSample(beforeMs + shiftMs, 0);

    try {
      mockOnSnapshot.mockImplementation((_q, onNext) => {
        onNext({ docs: [], metadata: { fromCache: false, hasPendingWrites: false } });
        return () => {};
      });

      const unsub = passService.subscribeRequests('hod_1', 'HOD', () => {});
      const activeWhere = mockWhere.mock.calls.find(
        (c) => c[0] === 'passActivatedAt' && c[1] === '>='
      );
      expect(activeWhere).toBeDefined();
      const windowTs = activeWhere![2] as Timestamp;
      // serverNow (~now+6h) - 3h = ~now+3h (at least 2.5h ahead of local Date.now())
      expect(windowTs.toMillis()).toBeGreaterThan(beforeMs + 2.5 * 60 * 60 * 1000);
      unsub();

      mockWhere.mockClear();
      mockGetDocs.mockResolvedValueOnce({ docs: [], empty: true });
      await passService.reconcileStaleHodActivePasses({
        hodUid: 'hod_1',
        hodName: 'Dr. Vivek Sharma (HOD)',
      });
      const staleWhere = mockWhere.mock.calls.find(
        (c) => c[0] === 'passActivatedAt' && c[1] === '<'
      );
      expect(staleWhere).toBeDefined();
      const cutoffTs = staleWhere![2] as Timestamp;
      expect(cutoffTs.toMillis()).toBeGreaterThan(beforeMs + 2.5 * 60 * 60 * 1000);
    } finally {
      serverTime.resetServerTimeSyncForTests();
    }
  });

  it('Follow-up Task 3: reconcileStaleHodActivePasses loops up to 4 rounds of 25, stops on <25 docs, and skips when resource-exhausted', async () => {
    const { passService } = await loadFreshServices(sharedIdb);
    const firebaseMod = await import('../src/firebase');
    firebaseMod.clearResourceExhausted();

    const makeBatchDocs = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, idx) =>
        makeFakeDoc(`${prefix}_${idx}`, {
          id: `${prefix}_${idx}`,
          gatePassNo: `GP2026-${prefix}${idx}`,
          studentUid: `stu_${idx}`,
          status: 'APPROVED_ACTIVE',
          passActivatedAt: Timestamp.fromMillis(Date.now() - 4 * 60 * 60 * 1000),
          createdAt: Timestamp.fromMillis(Date.now() - 5 * 60 * 60 * 1000),
          updatedAt: Timestamp.fromMillis(Date.now() - 4 * 60 * 60 * 1000),
        })
      );

    const reconcileSpy = vi
      .spyOn(passService, 'reconcileExpiredPasses')
      .mockImplementation(async ({ requests }) => ({
        expiredIds: requests.map((r) => r.id),
        failedIds: [],
      }));

    // Case A: Stops early when a fetch returns fewer than 25 docs (25 + 10 = 35 across 2 rounds)
    mockGetDocs
      .mockResolvedValueOnce({ docs: makeBatchDocs('r1', 25), empty: false })
      .mockResolvedValueOnce({ docs: makeBatchDocs('r2', 10), empty: false });
    const resPartial = await passService.reconcileStaleHodActivePasses({
      hodUid: 'hod_1',
      hodName: 'Dr. Vivek Sharma (HOD)',
    });
    expect(mockGetDocs).toHaveBeenCalledTimes(2);
    expect(resPartial.expiredIds).toHaveLength(35);

    // Case B: Caps at 4 rounds (max 100 passes) even if 5+ full pages exist
    mockGetDocs.mockClear();
    mockGetDocs
      .mockResolvedValueOnce({ docs: makeBatchDocs('b1', 25), empty: false })
      .mockResolvedValueOnce({ docs: makeBatchDocs('b2', 25), empty: false })
      .mockResolvedValueOnce({ docs: makeBatchDocs('b3', 25), empty: false })
      .mockResolvedValueOnce({ docs: makeBatchDocs('b4', 25), empty: false })
      .mockResolvedValueOnce({ docs: makeBatchDocs('b5', 25), empty: false });
    const resCapped = await passService.reconcileStaleHodActivePasses({
      hodUid: 'hod_1',
      hodName: 'Dr. Vivek Sharma (HOD)',
    });
    expect(mockGetDocs).toHaveBeenCalledTimes(4);
    expect(resCapped.expiredIds).toHaveLength(100);

    // Case C: Stops immediately before next round if resource-exhausted triggers mid-sweep
    mockGetDocs.mockClear();
    mockGetDocs
      .mockResolvedValueOnce({ docs: makeBatchDocs('x1', 25), empty: false })
      .mockResolvedValueOnce({ docs: makeBatchDocs('x2', 25), empty: false });
    reconcileSpy.mockImplementationOnce(async ({ requests }) => {
      firebaseMod.reportResourceExhausted();
      return { expiredIds: requests.map((r) => r.id), failedIds: [] };
    });
    try {
      const resExhausted = await passService.reconcileStaleHodActivePasses({
        hodUid: 'hod_1',
        hodName: 'Dr. Vivek Sharma (HOD)',
      });
      expect(mockGetDocs).toHaveBeenCalledTimes(1);
      expect(resExhausted.expiredIds).toHaveLength(25);

      // Subsequent invocation while exhausted runs 0 rounds
      mockGetDocs.mockClear();
      const resSkipped = await passService.reconcileStaleHodActivePasses({
        hodUid: 'hod_1',
        hodName: 'Dr. Vivek Sharma (HOD)',
      });
      expect(mockGetDocs).toHaveBeenCalledTimes(0);
      expect(resSkipped).toEqual({ expiredIds: [], failedIds: [] });
    } finally {
      firebaseMod.clearResourceExhausted();
      reconcileSpy.mockRestore();
    }
  });

  it('Follow-up Task 4: HOD subscribeRequests surfaces non-blocking 200-pending cap warning when pendingQ returns 200 docs', async () => {
    const { passService } = await loadFreshServices(sharedIdb);

    let pendingCallback: ((snap: { docs: ReturnType<typeof makeFakeDoc>[]; metadata: { fromCache: boolean; hasPendingWrites: boolean } }) => void) | null = null;
    let callIndex = 0;
    mockOnSnapshot.mockImplementation((_q, onNext) => {
      if (callIndex === 0) {
        pendingCallback = onNext;
      }
      callIndex += 1;
      onNext({
        docs: [],
        metadata: { fromCache: false, hasPendingWrites: false },
      });
      return () => {};
    });

    const warnings: Array<string | null> = [];
    const unsub = passService.subscribeRequests(
      'hod_1',
      'HOD',
      () => {},
      undefined,
      { onPendingCapWarning: (w) => warnings.push(w) }
    );

    expect(warnings).toEqual([null]);
    expect(pendingCallback).not.toBeNull();

    const docs200 = Array.from({ length: 200 }, (_, idx) =>
      makeFakeDoc(`p_${idx}`, {
        id: `p_${idx}`,
        gatePassNo: `GP2026-P${idx}`,
        studentUid: `stu_${idx}`,
        status: 'PENDING_HOD',
        createdAt: Timestamp.fromMillis(Date.now() - idx * 1000),
        updatedAt: Timestamp.fromMillis(Date.now() - idx * 1000),
      })
    );
    pendingCallback!({
      docs: docs200,
      metadata: { fromCache: false, hasPendingWrites: false },
    });
    expect(warnings[warnings.length - 1]).toBe('Showing the 200 oldest pending requests');

    pendingCallback!({
      docs: docs200.slice(0, 199),
      metadata: { fromCache: false, hasPendingWrites: false },
    });
    expect(warnings[warnings.length - 1]).toBeNull();

    unsub();
  });
});
