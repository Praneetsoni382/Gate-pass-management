import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockRunTransaction = vi.fn();
const mockGetDoc = vi.fn();
const mockDispatchNotification = vi.fn();
const mockCacheInvalidate = vi.fn();
const mockAuthState: { currentUser: null | { uid: string; getIdToken: () => Promise<string> } } = {
  currentUser: null,
};

vi.mock('../src/firebase', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/firebase')>();
  return {
    ...actual,
    get auth() {
      return mockAuthState;
    },
  };
});

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    runTransaction: (...args: unknown[]) => mockRunTransaction(...args),
    getDoc: (...args: unknown[]) => mockGetDoc(...args),
    doc: (...args: unknown[]) => ({ path: args.slice(1).join('/') }),
    serverTimestamp: () => 'SERVER_TS',
  };
});

vi.mock('../src/services/pushService', () => ({
  pushService: {
    dispatchGatePassEventNotification: (...args: unknown[]) => mockDispatchNotification(...args),
  },
}));

vi.mock('../src/services/cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/cache')>();
  return {
    ...actual,
    cacheInvalidationService: {
      ...actual.cacheInvalidationService,
      invalidate: (...args: unknown[]) => mockCacheInvalidate(...args),
    },
  };
});

import { passService } from '../src/services/passService';
import {
  getActionablePendingRequestIds,
  isRequestActionableForUser,
} from '../src/services/pendingRequestAlertService';
import { GatePassRequest } from '../src/types';

function makeReq(overrides: Partial<GatePassRequest> = {}): GatePassRequest {
  const now = 1_750_000_000_000;
  return {
    id: 'GP2026-OV0001',
    gatePassNo: 'GP2026-OV0001',
    studentUid: 'stu_1',
    studentName: 'Aarav Patel',
    studentLoginId: 'aarav@sistec.com',
    branch: 'CSE',
    academicBatch: '2025-29',
    parentContact: '9876543210',
    reason: 'Urgent medical checkup',
    status: 'PENDING_TG',
    tgUid: 'tg_1',
    tgName: 'Prof. Sharma',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('HOD Override Activate & TG Reject Unit Tests', () => {
  beforeEach(() => {
    mockRunTransaction.mockReset();
    mockGetDoc.mockReset();
    mockDispatchNotification.mockReset();
    mockCacheInvalidate.mockReset();
    mockDispatchNotification.mockResolvedValue({ ok: true });
    mockCacheInvalidate.mockResolvedValue(undefined);
    mockAuthState.currentUser = {
      uid: 'tg_1',
      getIdToken: async () => 'fake-id-token',
    };
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hodOverrideActivate transitions PENDING_TG -> APPROVED_ACTIVE with hodOverride: true and dispatches only HOD_APPROVED', async () => {
    const txUpdates: Array<{ path: string; data: Record<string, unknown> }> = [];
    mockRunTransaction.mockImplementation(async (_db, fn) => {
      const tx = {
        get: async (ref: { path: string }) => {
          if (ref.path === 'gatePassRequests/GP2026-OV0001') {
            return {
              exists: () => true,
              data: () => ({ id: 'GP2026-OV0001', status: 'PENDING_TG', tgUid: 'tg_1' }),
            };
          }
          return {
            exists: () => true,
            data: () => ({
              studentUid: 'stu_1',
              activeRequestId: 'GP2026-OV0001',
              status: 'PENDING_TG',
            }),
          };
        },
        update: (ref: { path: string }, data: Record<string, unknown>) => {
          txUpdates.push({ path: ref.path, data });
        },
      };
      return fn(tx);
    });
    mockGetDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ passActivatedAt: Date.now() }),
    });

    await passService.hodOverrideActivate('GP2026-OV0001', 'stu_1', 'hod_1', 'Dr. Vivek Sharma (HOD)');

    expect(txUpdates).toHaveLength(2);
    expect(txUpdates[0].path).toBe('gatePassRequests/GP2026-OV0001');
    expect(txUpdates[0].data).toMatchObject({
      status: 'APPROVED_ACTIVE',
      hodUid: 'hod_1',
      hodName: 'Dr. Vivek Sharma (HOD)',
      hodDecision: 'APPROVED',
      hodOverride: true,
      hodDecidedAt: 'SERVER_TS',
      passActivatedAt: 'SERVER_TS',
      updatedAt: 'SERVER_TS',
    });
    expect(txUpdates[0].data.qrNonce).toMatch(/^[a-f0-9]{32}$/);
    expect(txUpdates[0].data.tgDecision).toBeUndefined();

    expect(txUpdates[1].path).toBe('studentRequestLocks/stu_1');
    expect(txUpdates[1].data).toMatchObject({
      status: 'APPROVED_ACTIVE',
      passActivatedAt: 'SERVER_TS',
      updatedAt: 'SERVER_TS',
    });

    await new Promise((r) => setTimeout(r, 0));
    expect(mockDispatchNotification).toHaveBeenCalledTimes(1);
    expect(mockDispatchNotification).toHaveBeenCalledWith('GP2026-OV0001', 'HOD_APPROVED');
    expect(mockCacheInvalidate).toHaveBeenCalledWith('requests', {
      uid: 'stu_1',
      entityId: 'GP2026-OV0001',
    });
  });

  it('hodOverrideActivate throws friendly error if request is no longer PENDING_TG', async () => {
    mockRunTransaction.mockImplementation(async (_db, fn) => {
      const tx = {
        get: async (ref: { path: string }) => {
          if (ref.path.startsWith('gatePassRequests/')) {
            return { exists: () => true, data: () => ({ status: 'PENDING_HOD' }) };
          }
          return { exists: () => true, data: () => ({ activeRequestId: 'GP2026-OV0001' }) };
        },
        update: vi.fn(),
      };
      return fn(tx);
    });

    await expect(
      passService.hodOverrideActivate('GP2026-OV0001', 'stu_1', 'hod_1', 'Dr. HOD')
    ).rejects.toThrow('This request is no longer waiting for TG review.');
  });

  it('tgReject calls POST /api/requests/tg-reject with Bearer token and handles server errors cleanly', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await passService.tgReject('GP2026-OV0001');
    expect(fetchMock).toHaveBeenCalledWith('/api/requests/tg-reject', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer fake-id-token',
      },
      body: JSON.stringify({ requestId: 'GP2026-OV0001' }),
    });
    expect(mockCacheInvalidate).toHaveBeenCalledWith('requests', {
      uid: 'tg_1',
      entityId: 'GP2026-OV0001',
    });

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ ok: false, error: 'This request is no longer pending TG review.' }),
    });
    await expect(passService.tgReject('GP2026-OV0001')).rejects.toThrow(
      'This request is no longer pending TG review.'
    );
    expect(mockRunTransaction).not.toHaveBeenCalled();
  });

  it('tgReject falls back to atomic client Firestore purge when /api returns non-JSON HTML or 503 admin permission error', async () => {
    const deletedPaths: string[] = [];
    mockRunTransaction.mockImplementation(async (_db, fn) => {
      const tx = {
        get: async (ref: { path: string }) => {
          if (ref.path === 'gatePassRequests/GP2026-OV0001') {
            return {
              exists: () => true,
              data: () => ({
                id: 'GP2026-OV0001',
                status: 'PENDING_TG',
                tgUid: 'tg_1',
                studentUid: 'stu_1',
              }),
            };
          }
          return {
            exists: () => true,
            data: () => ({
              studentUid: 'stu_1',
              activeRequestId: 'GP2026-OV0001',
              status: 'PENDING_TG',
              tgUid: 'tg_1',
            }),
          };
        },
        delete: (ref: { path: string }) => {
          deletedPaths.push(ref.path);
        },
      };
      return fn(tx);
    });

    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON');
      },
    });
    vi.stubGlobal('fetch', fetchMock);

    await passService.tgReject('GP2026-OV0001', 'stu_1');
    expect(deletedPaths).toEqual([
      'gatePassRequests/GP2026-OV0001',
      'studentRequestLocks/stu_1',
    ]);
    expect(mockCacheInvalidate).toHaveBeenCalledWith('requests', {
      uid: 'stu_1',
      entityId: 'GP2026-OV0001',
    });

    deletedPaths.length = 0;
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 503,
      json: async () => ({
        ok: false,
        code: 'FIRESTORE_PERMISSION_DENIED',
        error: 'Server runtime service account lacks Cloud Datastore User permission.',
      }),
    });

    await passService.tgReject('GP2026-OV0001', 'stu_1');
    expect(deletedPaths).toEqual([
      'gatePassRequests/GP2026-OV0001',
      'studentRequestLocks/stu_1',
    ]);
  });

  it('keeps HOD sound alerts and Pending Approval queue strictly isolated from PENDING_TG and stops TG alert after reject purge', () => {
    const pendingTg = makeReq({ id: 'r_tg', status: 'PENDING_TG', tgUid: 'tg_1' });
    const pendingHod = makeReq({ id: 'r_hod', status: 'PENDING_HOD', tgUid: 'tg_1' });
    const overriddenActive = makeReq({
      id: 'r_ov',
      status: 'APPROVED_ACTIVE',
      hodOverride: true,
      hodDecision: 'APPROVED',
    });
    const requests = [pendingTg, pendingHod, overriddenActive];

    // HOD pending queue selector must ONLY include PENDING_HOD
    const hodPendingApprovalQueue = requests.filter((r) => r.status === 'PENDING_HOD');
    expect(hodPendingApprovalQueue.map((r) => r.id)).toEqual(['r_hod']);

    // HOD sound alert never fires for PENDING_TG or overridden APPROVED_ACTIVE
    expect(isRequestActionableForUser(pendingTg, 'HOD', 'hod_1')).toBe(false);
    expect(isRequestActionableForUser(overriddenActive, 'HOD', 'hod_1')).toBe(false);
    expect(getActionablePendingRequestIds(requests, 'HOD', 'hod_1')).toEqual(['r_hod']);

    // Assigned TG is alerted for PENDING_TG, and stops once rejected/purged from live list
    expect(getActionablePendingRequestIds(requests, 'TG', 'tg_1')).toEqual(['r_tg']);
    expect(getActionablePendingRequestIds([pendingHod, overriddenActive], 'TG', 'tg_1')).toEqual([]);
  });
});
