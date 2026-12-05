import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockRunTransaction = vi.fn();
const mockGetDoc = vi.fn();
const mockSetDoc = vi.fn();

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    runTransaction: (...args: unknown[]) => mockRunTransaction(...args),
    getDoc: (...args: unknown[]) => mockGetDoc(...args),
    setDoc: (...args: unknown[]) => mockSetDoc(...args),
    doc: (...args: unknown[]) => ({ path: args.slice(1).join('/') }),
    serverTimestamp: () => 'SERVER_TS',
  };
});

import {
  buildGatePassQrPayload,
  EXPIRY_SAFETY_BUFFER_MS,
  getNextExpiryTriggerDelayMs,
  getRoleExpiryStaggerMs,
  isPassLogicallyExpired,
  PASS_VALIDITY_MS,
  passService,
} from '../src/services/passService';
import {
  clearGuardScanSessionCache,
  guardScanService,
} from '../src/services/guardScanService';
import {
  getEstimatedServerNow,
  getServerTimeOffsetMs,
  isServerClockStale,
  recordServerClockSample,
  resetServerTimeSyncForTests,
} from '../src/utils/serverTime';
import {
  getHodRequestDisplayStatus,
  getTgRequestDisplayStatus,
  matchesHodHistoryStatus,
} from '../src/utils/historyFilters';
import { GatePassRequest } from '../src/types';

function makePass(overrides: Partial<GatePassRequest>): GatePassRequest {
  const now = 1_750_000_000_000;
  return {
    id: 'GP2026-TEST0001',
    gatePassNo: 'GP2026-TEST0001',
    studentUid: 'stu_1',
    studentName: 'Aarav Patel',
    studentLoginId: 'aarav1234@sistec.com',
    branch: 'CSE',
    academicBatch: '2025-29',
    parentContact: '9876543210',
    reason: 'Family medical visit',
    status: 'APPROVED_ACTIVE',
    tgUid: 'tg_1',
    tgName: 'Prof. Sharma',
    createdAt: now - 35 * 60_000,
    updatedAt: now - 35 * 60_000,
    passActivatedAt: now - 31 * 60_000,
    expiresAt: now - 60_000,
    ...overrides,
  };
}

describe('Server Clock Offset & Event-Driven Gate Pass Expiration', () => {
  beforeEach(() => {
    resetServerTimeSyncForTests();
    clearGuardScanSessionCache();
    mockRunTransaction.mockReset();
    mockGetDoc.mockReset();
    mockSetDoc.mockReset();
    mockSetDoc.mockResolvedValue(undefined);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-01T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    resetServerTimeSyncForTests();
    clearGuardScanSessionCache();
  });

  it('eliminates false early expiration under client clock skew via server clock offset', () => {
    const trueServerNow = Date.now() - 5 * 60_000; // Local PC clock is 5 minutes fast
    recordServerClockSample(trueServerNow, 0);

    expect(getServerTimeOffsetMs()).toBe(-5 * 60_000);
    expect(getEstimatedServerNow()).toBe(trueServerNow);

    // Pass activated 28 minutes ago on true server time -> still valid for 2 more minutes
    const pass = makePass({
      passActivatedAt: trueServerNow - 28 * 60_000,
      expiresAt: trueServerNow + 2 * 60_000,
    });

    // Even though local Date.now() > expiresAt by 3m, server-synced now knows pass is NOT expired!
    expect(Date.now()).toBeGreaterThan(pass.expiresAt!);
    expect(isPassLogicallyExpired(pass)).toBe(false);

    // Advance 3 minutes -> trueServerNow passes expiresAt + 1m -> expired
    vi.advanceTimersByTime(3 * 60_000);
    expect(isPassLogicallyExpired(pass)).toBe(true);
  });

  it('computes exact next trigger delay and returns null when no passes are APPROVED_ACTIVE', () => {
    const now = 1_750_000_000_000;

    expect(
      getNextExpiryTriggerDelayMs(
        [makePass({ status: 'EXPIRED' }), makePass({ status: 'PENDING_HOD' })],
        'STUDENT',
        now,
        0
      )
    ).toBeNull();

    const p1 = makePass({
      id: 'GP-1',
      passActivatedAt: now - 10 * 60_000,
      expiresAt: now + 20 * 60_000,
    });
    const p2 = makePass({
      id: 'GP-2',
      passActivatedAt: now - 25 * 60_000,
      expiresAt: now + 5 * 60_000,
    });

    const delayStudent = getNextExpiryTriggerDelayMs([p1, p2], 'STUDENT', now, 500);
    expect(delayStudent).toBe(5 * 60_000 + getRoleExpiryStaggerMs('STUDENT') + 500);

    const delayHod = getNextExpiryTriggerDelayMs([p1, p2], 'HOD', now, 500);
    expect(delayHod).toBeGreaterThan(delayStudent!);

    // Already past expiry + stagger -> trigger immediately (0ms)
    const overdue = makePass({
      id: 'GP-OVERDUE',
      passActivatedAt: now - PASS_VALIDITY_MS - 30_000,
      expiresAt: now - 30_000,
    });
    expect(getNextExpiryTriggerDelayMs([overdue], 'TG', now, 200)).toBe(0);
  });

  it('reconciles expired active passes on startup/resume without writing audit events', async () => {
    const now = Date.now();
    recordServerClockSample(now, 0);

    const writes: Array<{ path: string; data?: Record<string, unknown> }> = [];
    const deletes: string[] = [];

    mockRunTransaction.mockImplementation(async (_db, fn) => {
      const tx = {
        get: async (ref: { path: string }) => {
          if (ref.path.startsWith('gatePassRequests/')) {
            return {
              exists: () => true,
              data: () => ({
                status: 'APPROVED_ACTIVE',
                passActivatedAt: { toMillis: () => now - PASS_VALIDITY_MS - 20_000 },
              }),
            };
          }
          return {
            exists: () => true,
            data: () => ({ activeRequestId: 'GP2026-EXP1' }),
          };
        },
        update: (ref: { path: string }, data: Record<string, unknown>) => {
          writes.push({ path: ref.path, data });
        },
        delete: (ref: { path: string }) => {
          deletes.push(ref.path);
        },
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          writes.push({ path: ref.path, data });
        },
      };
      await fn(tx);
    });

    const overduePass = makePass({
      id: 'GP2026-EXP1',
      studentUid: 'stu_exp_1',
      passActivatedAt: now - PASS_VALIDITY_MS - EXPIRY_SAFETY_BUFFER_MS - 5000,
      expiresAt: now - EXPIRY_SAFETY_BUFFER_MS - 5000,
    });
    const stillValidPass = makePass({
      id: 'GP2026-VALID1',
      studentUid: 'stu_val_1',
      passActivatedAt: now - 10 * 60_000,
      expiresAt: now + 20 * 60_000,
    });

    const res = await passService.reconcileExpiredPasses({
      requests: [overduePass, stillValidPass],
      actorUid: 'hod_1',
      actorRole: 'HOD',
      actorName: 'Dr. HOD',
      staggerMs: EXPIRY_SAFETY_BUFFER_MS,
    });

    expect(res.expiredIds).toEqual(['GP2026-EXP1']);
    expect(res.failedIds).toEqual([]);
    expect(deletes).toEqual(['studentRequestLocks/stu_exp_1']);
    expect(writes.some((w) => w.path.startsWith('gatePassAuditEvents/'))).toBe(false);
    expect(writes.some((w) => w.path === 'gatePassRequests/GP2026-EXP1' && w.data?.status === 'EXPIRED')).toBe(true);
  });

  it('flags clock staleness on backward OS clock jumps and treats expired APPROVED_ACTIVE passes as expired in display filters', () => {
    const serverNow = Date.now();
    recordServerClockSample(serverNow, 0);
    expect(isServerClockStale(60_000)).toBe(false);

    // Simulate manual OS clock rollback of 10 minutes
    vi.setSystemTime(new Date(serverNow - 10 * 60_000));
    expect(isServerClockStale(60_000)).toBe(true);

    const logicallyExpired = makePass({
      status: 'APPROVED_ACTIVE',
      hodDecision: 'APPROVED',
      passActivatedAt: serverNow - PASS_VALIDITY_MS - 5000,
      expiresAt: serverNow - 5000,
    });
    expect(getHodRequestDisplayStatus(logicallyExpired, serverNow).label).toBe('HOD Approved · Expired');
    expect(getTgRequestDisplayStatus(logicallyExpired, serverNow).detail).toBe('Pass Expired');
    expect(matchesHodHistoryStatus(logicallyExpired, 'ACTIVE', serverNow)).toBe(false);
    expect(matchesHodHistoryStatus(logicallyExpired, 'EXPIRED', serverNow)).toBe(true);
  });

  it('reclaims orphaned lock when request is already EXPIRED and creates new request cleanly', async () => {
    const now = Date.now();
    recordServerClockSample(now, 0);

    let lockExists = true;
    const writes: Array<{ path: string; data?: Record<string, unknown> }> = [];
    const deletes: string[] = [];

    mockGetDoc.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'studentRequestLocks/stu_orphan_1') {
        return {
          exists: () => lockExists,
          data: () => ({
            studentUid: 'stu_orphan_1',
            activeRequestId: 'GP2026-OLD1',
            status: 'APPROVED_ACTIVE',
            passActivatedAt: { toMillis: () => now - PASS_VALIDITY_MS - 20_000 },
          }),
        };
      }
      return { exists: () => false, data: () => ({}) };
    });

    mockRunTransaction.mockImplementation(async (_db, fn) => {
      const tx = {
        get: async (ref: { path: string }) => {
          if (ref.path === 'gatePassRequests/GP2026-OLD1') {
            return {
              exists: () => true,
              data: () => ({
                status: 'EXPIRED',
                passActivatedAt: { toMillis: () => now - PASS_VALIDITY_MS - 20_000 },
              }),
            };
          }
          if (ref.path === 'studentRequestLocks/stu_orphan_1') {
            return {
              exists: () => lockExists,
              data: () => ({
                studentUid: 'stu_orphan_1',
                activeRequestId: 'GP2026-OLD1',
                status: 'APPROVED_ACTIVE',
                passActivatedAt: { toMillis: () => now - PASS_VALIDITY_MS - 20_000 },
              }),
            };
          }
          if (ref.path === 'studentProfiles/stu_orphan_1') {
            return {
              exists: () => true,
              data: () => ({
                fullName: 'Aarav Patel',
                loginId: 'aarav1234@sistec.com',
                branch: 'CSE',
                batchName: '2025-29',
                parentContact: '9876543210',
                assignedTgUid: 'tg_1',
                assignedTgName: 'Prof. Sharma',
              }),
            };
          }
          if (ref.path === 'tgDirectory/tg_1') {
            return {
              exists: () => true,
              data: () => ({ active: true, fullName: 'Prof. Sharma' }),
            };
          }
          return { exists: () => false, data: () => ({}) };
        },
        update: (ref: { path: string }, data: Record<string, unknown>) => {
          writes.push({ path: ref.path, data });
        },
        delete: (ref: { path: string }) => {
          if (ref.path === 'studentRequestLocks/stu_orphan_1') {
            lockExists = false;
          }
          deletes.push(ref.path);
        },
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          writes.push({ path: ref.path, data });
        },
      };
      await fn(tx);
    });

    const result = await passService.createRequest({
      studentUid: 'stu_orphan_1',
      studentName: 'Aarav Patel',
      studentLoginId: 'aarav1234@sistec.com',
      branch: 'CSE',
      academicBatch: '2025-29',
      parentContact: '9876543210',
      reason: 'Medical emergency checkup',
      tgUid: 'tg_1',
      tgName: 'Prof. Sharma',
    });

    expect(result.success).toBe(true);
    expect(result.request?.status).toBe('PENDING_TG');
    expect(deletes).toContain('studentRequestLocks/stu_orphan_1');
    expect(writes.some((w) => w.data?.status === 'PENDING_TG')).toBe(true);
  });

  it('auto-expires an APPROVED_ACTIVE pass right at the 30m boundary (within 1.5s) and creates the new request without permission error', async () => {
    const now = Date.now();
    recordServerClockSample(now, 0);

    let lockExists = true;
    let passStatus: 'APPROVED_ACTIVE' | 'EXPIRED' = 'APPROVED_ACTIVE';
    const activatedAt = now - PASS_VALIDITY_MS - 200; // 200ms past 30m expiry
    const writes: Array<{ path: string; data?: Record<string, unknown> }> = [];
    const deletes: string[] = [];

    mockGetDoc.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'studentRequestLocks/stu_boundary_1') {
        return {
          exists: () => lockExists,
          data: () => ({
            studentUid: 'stu_boundary_1',
            activeRequestId: 'GP2026-BOUND1',
            status: 'APPROVED_ACTIVE',
            passActivatedAt: { toMillis: () => activatedAt },
          }),
        };
      }
      return { exists: () => false, data: () => ({}) };
    });

    mockRunTransaction.mockImplementation(async (_db, fn) => {
      const tx = {
        get: async (ref: { path: string }) => {
          if (ref.path === 'gatePassRequests/GP2026-BOUND1') {
            return {
              exists: () => true,
              data: () => ({
                status: passStatus,
                passActivatedAt: { toMillis: () => activatedAt },
              }),
            };
          }
          if (ref.path === 'studentRequestLocks/stu_boundary_1') {
            return {
              exists: () => lockExists,
              data: () => ({
                studentUid: 'stu_boundary_1',
                activeRequestId: 'GP2026-BOUND1',
                status: passStatus,
                passActivatedAt: { toMillis: () => activatedAt },
              }),
            };
          }
          if (ref.path === 'studentProfiles/stu_boundary_1') {
            return {
              exists: () => true,
              data: () => ({
                fullName: 'Riya Verma',
                loginId: 'riya1234@sistec.com',
                branch: 'CSE',
                batchName: '2025-29',
                parentContact: '9876543210',
                assignedTgUid: 'tg_1',
                assignedTgName: 'Prof. Sharma',
              }),
            };
          }
          if (ref.path === 'tgDirectory/tg_1') {
            return {
              exists: () => true,
              data: () => ({ active: true, fullName: 'Prof. Sharma' }),
            };
          }
          return { exists: () => false, data: () => ({}) };
        },
        update: (ref: { path: string }, data: Record<string, unknown>) => {
          if (ref.path === 'gatePassRequests/GP2026-BOUND1' && data.status === 'EXPIRED') {
            passStatus = 'EXPIRED';
          }
          writes.push({ path: ref.path, data });
        },
        delete: (ref: { path: string }) => {
          if (ref.path === 'studentRequestLocks/stu_boundary_1') {
            lockExists = false;
          }
          deletes.push(ref.path);
        },
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          writes.push({ path: ref.path, data });
        },
      };
      await fn(tx);
    });

    const createPromise = passService.createRequest({
      studentUid: 'stu_boundary_1',
      studentName: 'Riya Verma',
      studentLoginId: 'riya1234@sistec.com',
      branch: 'CSE',
      academicBatch: '2025-29',
      parentContact: '9876543210',
      reason: 'Urgent family appointment',
      tgUid: 'tg_1',
      tgName: 'Prof. Sharma',
    });

    await vi.advanceTimersByTimeAsync(1500);
    const result = await createPromise;

    expect(result.success).toBe(true);
    expect(result.request?.status).toBe('PENDING_TG');
    expect(passStatus).toBe('EXPIRED');
    expect(deletes).toContain('studentRequestLocks/stu_boundary_1');
    expect(writes.some((w) => w.path.startsWith('gatePassAuditEvents/'))).toBe(false);
    expect(writes.some((w) => w.data?.status === 'PENDING_TG')).toBe(true);
  });

  it('allows a student with no previous pass to create a request cleanly (scenario a)', async () => {
    const now = Date.now();
    recordServerClockSample(now, 0);

    const writes: Array<{ path: string; data?: Record<string, unknown> }> = [];

    mockGetDoc.mockResolvedValue({ exists: () => false, data: () => ({}) });

    mockRunTransaction.mockImplementation(async (_db, fn) => {
      const tx = {
        get: async (ref: { path: string }) => {
          if (ref.path === 'studentProfiles/stu_fresh_1') {
            return {
              exists: () => true,
              data: () => ({
                fullName: 'Kabir Mehta',
                loginId: 'kabir1234@sistec.com',
                branch: 'CSE',
                batchName: '2025-29',
                parentContact: '9876543210',
                photoVersionId: 'pv_1',
                assignedTgUid: 'tg_1',
                assignedTgName: 'Prof. Sharma',
              }),
            };
          }
          if (ref.path === 'tgDirectory/tg_1') {
            return {
              exists: () => true,
              data: () => ({ active: true, fullName: 'Prof. Sharma' }),
            };
          }
          return { exists: () => false, data: () => ({}) };
        },
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          writes.push({ path: ref.path, data });
        },
        update: vi.fn(),
        delete: vi.fn(),
      };
      await fn(tx);
    });

    const result = await passService.createRequest({
      studentUid: 'stu_fresh_1',
      studentName: 'Kabir Mehta',
      studentLoginId: 'kabir1234@sistec.com',
      branch: 'CSE',
      academicBatch: '2025-29',
      parentContact: '9876543210',
      reason: 'Bank document verification',
      tgUid: 'tg_1',
      tgName: 'Prof. Sharma',
    });

    expect(result.success).toBe(true);
    expect(result.request?.status).toBe('PENDING_TG');
    expect(writes.some((w) => w.path.startsWith('gatePassRequests/GP') && w.data?.status === 'PENDING_TG')).toBe(true);
    expect(writes.some((w) => w.path === 'studentRequestLocks/stu_fresh_1' && w.data?.status === 'PENDING_TG')).toBe(true);
    expect(writes.some((w) => w.path.startsWith('gatePassAuditEvents/'))).toBe(false);
  });

  it('blocks a student whose active pass has not yet expired with the proper message (scenario c)', async () => {
    const now = Date.now();
    recordServerClockSample(now, 0);

    mockGetDoc.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'studentRequestLocks/stu_active_1') {
        return {
          exists: () => true,
          data: () => ({
            studentUid: 'stu_active_1',
            activeRequestId: 'GP2026-ACT1',
            status: 'APPROVED_ACTIVE',
            passActivatedAt: { toMillis: () => now - 10 * 60_000 }, // 20 mins remaining
          }),
        };
      }
      return { exists: () => false, data: () => ({}) };
    });

    const result = await passService.createRequest({
      studentUid: 'stu_active_1',
      studentName: 'Kabir Mehta',
      studentLoginId: 'kabir1234@sistec.com',
      branch: 'CSE',
      academicBatch: '2025-29',
      parentContact: '9876543210',
      reason: 'Duplicate request while pass active',
      tgUid: 'tg_1',
      tgName: 'Prof. Sharma',
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe(
      'You already have an unresolved request or an active gate pass. You cannot submit another request until it is resolved or expired.'
    );
    expect(mockRunTransaction).not.toHaveBeenCalled();
  });

  it('completes TG approve -> HOD approve -> Guard QR scan verification cleanly (scenario d)', async () => {
    const now = Date.now();
    recordServerClockSample(now, 0);

    let reqState: Record<string, unknown> = {
      id: 'GP2026-FLOW1',
      gatePassNo: 'GP2026-FLOW1',
      studentUid: 'stu_flow_1',
      studentName: 'Ananya Verma',
      studentLoginId: 'ananya1234@sistec.com',
      branch: 'CSE',
      academicBatch: '2025-29',
      parentContact: '9876543210',
      photoVersionId: 'pv_flow_1',
      reason: 'Dental clinic visit',
      status: 'PENDING_TG',
      tgUid: 'tg_1',
      tgName: 'Prof. Sharma',
      createdAt: { toMillis: () => now - 60_000 },
      updatedAt: { toMillis: () => now - 60_000 },
    };
    let lockState: Record<string, unknown> = {
      studentUid: 'stu_flow_1',
      activeRequestId: 'GP2026-FLOW1',
      status: 'PENDING_TG',
      tgUid: 'tg_1',
    };

    mockRunTransaction.mockImplementation(async (_db, fn) => {
      const tx = {
        get: async (ref: { path: string }) => {
          if (ref.path === 'gatePassRequests/GP2026-FLOW1') {
            return { exists: () => true, data: () => ({ ...reqState }) };
          }
          if (ref.path === 'studentRequestLocks/stu_flow_1') {
            return { exists: () => true, data: () => ({ ...lockState }) };
          }
          return { exists: () => false, data: () => ({}) };
        },
        update: (ref: { path: string }, data: Record<string, unknown>) => {
          const resolvedData = { ...data };
          for (const key of ['tgDecidedAt', 'hodDecidedAt', 'passActivatedAt', 'updatedAt']) {
            if (resolvedData[key] === 'SERVER_TS') {
              resolvedData[key] = { toMillis: () => now };
            }
          }
          if (ref.path === 'gatePassRequests/GP2026-FLOW1') {
            reqState = { ...reqState, ...resolvedData };
          } else if (ref.path === 'studentRequestLocks/stu_flow_1') {
            lockState = { ...lockState, ...resolvedData };
          }
        },
        set: vi.fn(),
        delete: vi.fn(),
      };
      await fn(tx);
    });

    mockGetDoc.mockImplementation(async (ref: { path: string }) => {
      if (ref.path === 'gatePassRequests/GP2026-FLOW1') {
        return { exists: () => true, data: () => ({ ...reqState }) };
      }
      return { exists: () => false, data: () => ({}) };
    });

    // Step 1: TG Approve
    await passService.tgApprove('GP2026-FLOW1', 'stu_flow_1', 'tg_1', 'Prof. Sharma', 'Ananya Verma');
    expect(reqState.status).toBe('PENDING_HOD');
    expect(reqState.tgDecision).toBe('APPROVED');
    expect(lockState.status).toBe('PENDING_HOD');

    // Step 2: HOD Approve
    await passService.hodApprove(
      'GP2026-FLOW1',
      'stu_flow_1',
      'hod_1',
      'Dr. Vivek Sharma (HOD)',
      'Ananya Verma'
    );
    expect(reqState.status).toBe('APPROVED_ACTIVE');
    expect(reqState.hodDecision).toBe('APPROVED');
    expect(typeof reqState.qrNonce).toBe('string');
    expect(String(reqState.qrNonce)).toMatch(/^[a-f0-9]{32}$/);
    expect(lockState.status).toBe('APPROVED_ACTIVE');

    // Step 3: Guard QR Scan (valid pass -> VERIFIED and writes 1 gateScans doc)
    const qrPayload = buildGatePassQrPayload('GP2026-FLOW1', String(reqState.qrNonce));
    const verifiedOutcome = await guardScanService.verifyAndRecordQrScan({
      rawQrText: qrPayload,
      guardUid: 'guard_1',
      guardName: 'Ramesh Kumar',
    });
    expect(verifiedOutcome.result).toBe('VERIFIED');
    expect(verifiedOutcome.scanRecordWritten).toBe(true);
    expect(mockSetDoc).toHaveBeenCalledTimes(1);

    // Invalid QR nonce must return REJECTED with zero additional gateScans writes
    const badNonce = `${String(reqState.qrNonce).slice(0, 31)}${
      String(reqState.qrNonce).endsWith('0') ? '1' : '0'
    }`;
    const rejectedOutcome = await guardScanService.verifyAndRecordQrScan({
      rawQrText: buildGatePassQrPayload('GP2026-FLOW1', badNonce),
      guardUid: 'guard_1',
      guardName: 'Ramesh Kumar',
    });
    expect(rejectedOutcome.result).toBe('REJECTED');
    expect(rejectedOutcome.scanRecordWritten).toBe(false);
    expect(mockSetDoc).toHaveBeenCalledTimes(1);
  });
});
