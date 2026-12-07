import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

type StoreMap = Map<string, Record<string, unknown>>;

const mockState = {
  collections: new Map<string, StoreMap>(),
  rateLimitCounts: new Map<string, number>(),
  rateLimitAllowed: true,
  throwIndexErrorOnNotifQuery: false,
  throwPermissionDeniedOnTx: false,
  tokenMap: new Map<
    string,
    { uid: string; firebase?: { sign_in_provider?: string }; email?: string }
  >(),
};

function getCollectionMap(name: string): StoreMap {
  let col = mockState.collections.get(name);
  if (!col) {
    col = new Map<string, Record<string, unknown>>();
    mockState.collections.set(name, col);
  }
  return col;
}

function makeDocRef(collectionName: string, docId: string) {
  return {
    id: docId,
    path: `${collectionName}/${docId}`,
    collectionName,
    async get() {
      const data = getCollectionMap(collectionName).get(docId);
      return {
        id: docId,
        exists: data !== undefined,
        data: () => (data ? { ...data } : undefined),
        ref: makeDocRef(collectionName, docId),
      };
    },
  };
}

function runQuery(collectionName: string, field: string, value: unknown, maxCount: number) {
  if (collectionName === 'notifications' && mockState.throwIndexErrorOnNotifQuery) {
    const err = new Error('9 FAILED_PRECONDITION: The query requires an index.');
    (err as Error & { code?: number }).code = 9;
    throw err;
  }
  const map = getCollectionMap(collectionName);
  const docs: Array<{
    id: string;
    data: () => Record<string, unknown>;
    ref: ReturnType<typeof makeDocRef>;
  }> = [];
  for (const [id, data] of map.entries()) {
    if (data[field] === value) {
      docs.push({
        id,
        data: () => ({ ...data }),
        ref: makeDocRef(collectionName, id),
      });
      if (docs.length >= maxCount) break;
    }
  }
  return { docs, empty: docs.length === 0 };
}

function makeFakeDb() {
  return {
    collection(collectionName: string) {
      return {
        doc(docId: string) {
          return makeDocRef(collectionName, docId);
        },
        where(field: string, _op: string, value: unknown) {
          return {
            limit(maxCount: number) {
              return {
                __isQuery: true,
                collectionName,
                field,
                value,
                maxCount,
                async get() {
                  return runQuery(collectionName, field, value, maxCount);
                },
              };
            },
          };
        },
      };
    },
    batch() {
      const pendingDeletes: Array<{ collectionName: string; docId: string }> = [];
      return {
        delete(ref: ReturnType<typeof makeDocRef>) {
          pendingDeletes.push({ collectionName: ref.collectionName, docId: ref.id });
        },
        async commit() {
          for (const del of pendingDeletes) {
            getCollectionMap(del.collectionName).delete(del.docId);
          }
        },
      };
    },
    async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
      if (mockState.throwPermissionDeniedOnTx) {
        const err = new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.');
        (err as Error & { code?: number }).code = 7;
        throw err;
      }
      let writePhaseStarted = false;
      const pendingDeletes: Array<{ collectionName: string; docId: string }> = [];

      const tx = {
        async get(target: unknown) {
          if (writePhaseStarted) {
            throw new Error('Firestore transactions require all reads before all writes.');
          }
          if (
            target &&
            typeof target === 'object' &&
            '__isQuery' in target &&
            (target as { __isQuery?: boolean }).__isQuery
          ) {
            const q = target as {
              collectionName: string;
              field: string;
              value: unknown;
              maxCount: number;
            };
            return runQuery(q.collectionName, q.field, q.value, q.maxCount);
          }

          const ref = target as ReturnType<typeof makeDocRef>;
          return ref.get();
        },
        delete(ref: ReturnType<typeof makeDocRef>) {
          writePhaseStarted = true;
          pendingDeletes.push({ collectionName: ref.collectionName, docId: ref.id });
        },
      };

      const result = await fn(tx);
      for (const del of pendingDeletes) {
        getCollectionMap(del.collectionName).delete(del.docId);
      }
      return result;
    },
  };
}

vi.mock('../server/adminFirebase.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../server/adminFirebase.js')>();
  return {
    ...actual,
    getAdminServices: () => ({
      ok: true as const,
      adminApp: {} as never,
      adminAuth: {
        verifyIdToken: async (token: string) => {
          const entry = mockState.tokenMap.get(token);
          if (!entry) throw new Error('Invalid token');
          return entry;
        },
      } as never,
      db: makeFakeDb() as never,
      messaging: {} as never,
      appletConfig: actual.loadAppletConfig(),
    }),
    enforceSharedRateLimit: async (_db: unknown, limitId: string, _scope: unknown, maxCount: number) => {
      if (!mockState.rateLimitAllowed) return false;
      const prev = mockState.rateLimitCounts.get(limitId) || 0;
      if (prev >= maxCount) return false;
      mockState.rateLimitCounts.set(limitId, prev + 1);
      return true;
    },
  };
});

import { createApiApp } from '../server/recoveryService';

describe('POST /api/requests/tg-reject Endpoint Security & Atomic Purge', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (!server) return;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    mockState.collections.clear();
    mockState.rateLimitCounts.clear();
    mockState.rateLimitAllowed = true;
    mockState.throwIndexErrorOnNotifQuery = false;
    mockState.throwPermissionDeniedOnTx = false;
    mockState.tokenMap.clear();

    mockState.tokenMap.set('tok_tg1', {
      uid: 'tg_1',
      email: 'sharma@tg.com',
      firebase: { sign_in_provider: 'password' },
    });
    mockState.tokenMap.set('tok_tg2', {
      uid: 'tg_2',
      email: 'verma@tg.com',
      firebase: { sign_in_provider: 'password' },
    });
    mockState.tokenMap.set('tok_hod', {
      uid: 'hod_1',
      email: 'hod@sistec.com',
      firebase: { sign_in_provider: 'password' },
    });
    mockState.tokenMap.set('tok_stu', {
      uid: 'stu_1',
      email: 'stu1@sistec.com',
      firebase: { sign_in_provider: 'password' },
    });
    mockState.tokenMap.set('tok_google_tg1', {
      uid: 'tg_1',
      email: 'sharma@tg.com',
      firebase: { sign_in_provider: 'google.com' },
    });

    const users = getCollectionMap('users');
    users.set('tg_1', {
      uid: 'tg_1',
      role: 'TG',
      accountStatus: 'ACTIVE',
      mustChangePassword: false,
      profileCompleted: true,
    });
    users.set('tg_2', {
      uid: 'tg_2',
      role: 'TG',
      accountStatus: 'ACTIVE',
      mustChangePassword: false,
      profileCompleted: true,
    });
    users.set('hod_1', {
      uid: 'hod_1',
      role: 'HOD',
      accountStatus: 'ACTIVE',
      mustChangePassword: false,
      profileCompleted: true,
    });
    users.set('stu_1', {
      uid: 'stu_1',
      role: 'STUDENT',
      accountStatus: 'ACTIVE',
      mustChangePassword: false,
      profileCompleted: true,
    });

    const requests = getCollectionMap('gatePassRequests');
    requests.set('GP2026-REQ0001', {
      id: 'GP2026-REQ0001',
      gatePassNo: 'GP2026-REQ0001',
      studentUid: 'stu_1',
      tgUid: 'tg_1',
      status: 'PENDING_TG',
    });

    const locks = getCollectionMap('studentRequestLocks');
    locks.set('stu_1', {
      studentUid: 'stu_1',
      activeRequestId: 'GP2026-REQ0001',
      status: 'PENDING_TG',
      tgUid: 'tg_1',
    });

    const eventLocks = getCollectionMap('notificationEventLocks');
    eventLocks.set('GATE_PASS_CREATED_GP2026-REQ0001', { requestId: 'GP2026-REQ0001' });
    eventLocks.set('TG_APPROVED_GP2026-REQ0001', { requestId: 'GP2026-REQ0001' });
    eventLocks.set('HOD_APPROVED_GP2026-REQ0001', { requestId: 'GP2026-REQ0001' });
    eventLocks.set('GATE_PASS_CREATED_OTHER', { requestId: 'OTHER' });

    const notifications = getCollectionMap('notifications');
    notifications.set('notif_GATE_PASS_CREATED_GP2026-REQ0001', {
      id: 'notif_GATE_PASS_CREATED_GP2026-REQ0001',
      requestId: 'GP2026-REQ0001',
    });
    notifications.set('notif_1', { id: 'notif_1', requestId: 'GP2026-REQ0001' });
    notifications.set('notif_2', { id: 'notif_2', requestId: 'GP2026-REQ0001' });
    notifications.set('notif_other', { id: 'notif_other', requestId: 'OTHER' });
  });

  it('rejects unauthenticated, non-password, and invalid payloads', async () => {
    const noAuth = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: 'GP2026-REQ0001' }),
    });
    expect(noAuth.status).toBe(401);

    const badToken = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer forged_token' },
      body: JSON.stringify({ requestId: 'GP2026-REQ0001' }),
    });
    expect(badToken.status).toBe(401);

    const googleProvider = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_google_tg1' },
      body: JSON.stringify({ requestId: 'GP2026-REQ0001' }),
    });
    expect(googleProvider.status).toBe(403);

    const extraField = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_tg1' },
      body: JSON.stringify({ requestId: 'GP2026-REQ0001', reason: 'not allowed' }),
    });
    expect(extraField.status).toBe(400);

    const badReqId = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_tg1' },
      body: JSON.stringify({ requestId: '../etc/passwd' }),
    });
    expect(badReqId.status).toBe(400);
  });

  it('rejects non-TG callers, inactive/uncompleted TGs, and unassigned TGs with 403', async () => {
    for (const token of ['tok_hod', 'tok_stu', 'tok_tg2']) {
      const resp = await fetch(`${baseUrl}/api/requests/tg-reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ requestId: 'GP2026-REQ0001' }),
      });
      expect(resp.status).toBe(403);
    }

    // Disabled TG
    getCollectionMap('users').set('tg_1', {
      uid: 'tg_1',
      role: 'TG',
      accountStatus: 'DISABLED',
      mustChangePassword: false,
      profileCompleted: true,
    });
    const disabledResp = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_tg1' },
      body: JSON.stringify({ requestId: 'GP2026-REQ0001' }),
    });
    expect(disabledResp.status).toBe(403);
  });

  it('returns 404 when request does not exist and 409 when status is no longer PENDING_TG', async () => {
    const missingResp = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_tg1' },
      body: JSON.stringify({ requestId: 'GP2026-MISSING' }),
    });
    expect(missingResp.status).toBe(404);

    for (const status of ['PENDING_HOD', 'APPROVED_ACTIVE', 'EXPIRED']) {
      getCollectionMap('gatePassRequests').set('GP2026-REQ0001', {
        id: 'GP2026-REQ0001',
        studentUid: 'stu_1',
        tgUid: 'tg_1',
        status,
      });
      const resp = await fetch(`${baseUrl}/api/requests/tg-reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_tg1' },
        body: JSON.stringify({ requestId: 'GP2026-REQ0001' }),
      });
      expect(resp.status).toBe(409);
      const body = (await resp.json()) as { error?: string };
      expect(body.error).toBe('This request is no longer pending TG review.');
    }
  });

  it('enforces 429 rate limiting and atomically purges request, lock, event locks, and notifications on 200', async () => {
    mockState.rateLimitAllowed = false;
    const rateLimitedResp = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_tg1' },
      body: JSON.stringify({ requestId: 'GP2026-REQ0001' }),
    });
    expect(rateLimitedResp.status).toBe(429);

    mockState.rateLimitAllowed = true;
    const okResp = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_tg1' },
      body: JSON.stringify({ requestId: 'GP2026-REQ0001' }),
    });
    expect(okResp.status).toBe(200);
    const json = (await okResp.json()) as { ok?: boolean };
    expect(json).toEqual({ ok: true });

    expect(getCollectionMap('gatePassRequests').has('GP2026-REQ0001')).toBe(false);
    expect(getCollectionMap('studentRequestLocks').has('stu_1')).toBe(false);
    expect(getCollectionMap('notificationEventLocks').has('GATE_PASS_CREATED_GP2026-REQ0001')).toBe(false);
    expect(getCollectionMap('notificationEventLocks').has('TG_APPROVED_GP2026-REQ0001')).toBe(false);
    expect(getCollectionMap('notificationEventLocks').has('HOD_APPROVED_GP2026-REQ0001')).toBe(false);
    expect(getCollectionMap('notifications').has('notif_1')).toBe(false);
    expect(getCollectionMap('notifications').has('notif_2')).toBe(false);

    // Unrelated records remain completely untouched
    expect(getCollectionMap('notificationEventLocks').has('GATE_PASS_CREATED_OTHER')).toBe(true);
    expect(getCollectionMap('notifications').has('notif_other')).toBe(true);
  });

  it('preserves studentRequestLocks if activeRequestId points to a different request', async () => {
    getCollectionMap('studentRequestLocks').set('stu_1', {
      studentUid: 'stu_1',
      activeRequestId: 'GP2026-NEWER002',
      status: 'PENDING_TG',
      tgUid: 'tg_1',
    });

    const okResp = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_tg1' },
      body: JSON.stringify({ requestId: 'GP2026-REQ0001' }),
    });
    expect(okResp.status).toBe(200);
    expect(getCollectionMap('gatePassRequests').has('GP2026-REQ0001')).toBe(false);
    expect(getCollectionMap('studentRequestLocks').get('stu_1')?.activeRequestId).toBe('GP2026-NEWER002');
  });

  it('succeeds even when notifications requestId query fails with missing index (Enterprise Firestore) and purges deterministic notification docs', async () => {
    mockState.throwIndexErrorOnNotifQuery = true;

    const okResp = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_tg1' },
      body: JSON.stringify({ requestId: 'GP2026-REQ0001' }),
    });
    expect(okResp.status).toBe(200);
    expect(getCollectionMap('gatePassRequests').has('GP2026-REQ0001')).toBe(false);
    expect(getCollectionMap('studentRequestLocks').has('stu_1')).toBe(false);
    expect(getCollectionMap('notifications').has('notif_GATE_PASS_CREATED_GP2026-REQ0001')).toBe(false);
  });

  it('returns clear FIRESTORE_PERMISSION_DENIED diagnostic when server service account lacks IAM permissions', async () => {
    mockState.throwPermissionDeniedOnTx = true;

    const resp = await fetch(`${baseUrl}/api/requests/tg-reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok_tg1' },
      body: JSON.stringify({ requestId: 'GP2026-REQ0001' }),
    });
    expect(resp.status).toBe(503);
    const body = (await resp.json()) as { code?: string; error?: string };
    expect(body.code).toBe('FIRESTORE_PERMISSION_DENIED');
    expect(body.error).toContain('roles/datastore.user');
  });
});
