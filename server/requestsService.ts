import crypto from 'node:crypto';
import express from 'express';
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { enforceSharedRateLimit, getAdminServices } from './adminFirebase.js';

const REQUESTS_COL = 'gatePassRequests';
const LOCKS_COL = 'studentRequestLocks';
const EVENT_LOCKS_COL = 'notificationEventLocks';
const NOTIFICATIONS_COL = 'notifications';
const USERS_COL = 'users';

const TG_REJECT_WINDOW_MS = 60 * 1000;
const TG_REJECT_MAX_PER_WINDOW = 20;

const memoryRateLimitMap = new Map<string, number[]>();

function checkSlidingWindowMemoryLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const prev = memoryRateLimitMap.get(key) || [];
  const active = prev.filter((ts) => now - ts < windowMs);
  if (active.length >= maxRequests) {
    memoryRateLimitMap.set(key, active);
    return false;
  }
  active.push(now);
  memoryRateLimitMap.set(key, active);
  return true;
}

function makeSafeRateLimitId(prefix: string, raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_');
  return `${prefix}_${cleaned}`.slice(0, 120);
}

function makeSafeNotifDocId(eventType: string, requestId: string): string {
  const cleaned = `${eventType}_${requestId}`
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_');
  return `notif_${cleaned}`.slice(0, 120);
}

function isFirestorePermissionDenied(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code === 7 ||
    code === 'permission-denied' ||
    code === 'PERMISSION_DENIED' ||
    /permission[_\s-]*denied|insufficient permissions/i.test(msg)
  );
}

function sendRequestError(
  res: Response,
  status: number,
  code: string,
  message: string,
  route: string,
  internalErr?: unknown
): void {
  const requestId = crypto.randomUUID();
  if (internalErr) {
    const raw = internalErr instanceof Error ? internalErr.message : String(internalErr);
    const sanitized = raw
      .replace(/-----BEGIN[\s\S]*?-----END[^-]+-----/g, '[REDACTED_KEY]')
      .slice(0, 260);
    console.error(
      '[RequestsAPI]',
      JSON.stringify({ requestId, route, status, code, detail: sanitized })
    );
  }
  if (!res.headersSent) {
    res.status(status).json({
      success: false,
      ok: false,
      code,
      message,
      error: message,
      requestId,
    });
  }
}

const tgRejectSchema = z
  .object({
    requestId: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  })
  .strict();

export function createRequestsRouter(): Router {
  const router = express.Router();

  router.post('/tg-reject', async (req: Request, res: Response) => {
    const authHeader = String(req.headers.authorization || '');
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
      sendRequestError(
        res,
        401,
        'UNAUTHENTICATED',
        'Missing Authorization Bearer ID token.',
        'POST /api/requests/tg-reject'
      );
      return;
    }

    const adminRes = getAdminServices();
    if (!adminRes.ok) {
      sendRequestError(
        res,
        503,
        adminRes.code,
        adminRes.message,
        'POST /api/requests/tg-reject'
      );
      return;
    }

    let callerUid = '';
    try {
      const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
      const signInProvider = (decoded.firebase as { sign_in_provider?: string } | undefined)
        ?.sign_in_provider;
      if (signInProvider !== 'password') {
        sendRequestError(
          res,
          403,
          'INVALID_AUTH_PROVIDER',
          'Institutional email/password authentication is required.',
          'POST /api/requests/tg-reject'
        );
        return;
      }
      callerUid = decoded.uid;
    } catch (err) {
      sendRequestError(
        res,
        401,
        'INVALID_ID_TOKEN',
        err instanceof Error ? err.message : 'Invalid or expired Firebase ID token.',
        'POST /api/requests/tg-reject'
      );
      return;
    }

    const parsed = tgRejectSchema.safeParse(req.body);
    if (!parsed.success) {
      sendRequestError(
        res,
        400,
        'INVALID_PAYLOAD',
        'Invalid request payload. Expected { requestId }.',
        'POST /api/requests/tg-reject'
      );
      return;
    }

    const { db } = adminRes;
    const { requestId } = parsed.data;

    try {
      const preCallerSnap = await db.collection(USERS_COL).doc(callerUid).get();
      if (!preCallerSnap.exists) {
        sendRequestError(
          res,
          403,
          'USER_NOT_PROVISIONED',
          'Authoritative user record not found.',
          'POST /api/requests/tg-reject'
        );
        return;
      }

      const preCaller = preCallerSnap.data()!;
      if (
        preCaller.role !== 'TG' ||
        preCaller.accountStatus !== 'ACTIVE' ||
        preCaller.mustChangePassword === true ||
        preCaller.profileCompleted !== true
      ) {
        sendRequestError(
          res,
          403,
          'FORBIDDEN',
          'Only an active Teacher Guardian with a completed profile may reject assigned requests.',
          'POST /api/requests/tg-reject'
        );
        return;
      }

      if (!checkSlidingWindowMemoryLimit(`tg_reject:${callerUid}`, TG_REJECT_MAX_PER_WINDOW, TG_REJECT_WINDOW_MS)) {
        sendRequestError(
          res,
          429,
          'RATE_LIMITED',
          'Too many reject requests. Please wait a minute and try again.',
          'POST /api/requests/tg-reject'
        );
        return;
      }

      const sharedAllowed = await enforceSharedRateLimit(
        db,
        makeSafeRateLimitId('tg_reject', callerUid),
        'TG_REJECT',
        TG_REJECT_MAX_PER_WINDOW,
        TG_REJECT_WINDOW_MS
      );
      if (!sharedAllowed) {
        sendRequestError(
          res,
          429,
          'RATE_LIMITED',
          'Too many reject requests. Please wait a minute and try again.',
          'POST /api/requests/tg-reject'
        );
        return;
      }

      const outcome = await db.runTransaction(async (tx) => {
        const callerRef = db.collection(USERS_COL).doc(callerUid);
        const reqRef = db.collection(REQUESTS_COL).doc(requestId);

        const [callerSnap, reqSnap] = await Promise.all([
          tx.get(callerRef),
          tx.get(reqRef),
        ]);

        const callerData = callerSnap.exists ? callerSnap.data() : null;
        if (
          !callerData ||
          callerData.role !== 'TG' ||
          callerData.accountStatus !== 'ACTIVE' ||
          callerData.mustChangePassword === true ||
          callerData.profileCompleted !== true
        ) {
          return {
            ok: false as const,
            status: 403,
            code: 'FORBIDDEN',
            error: 'Only an active Teacher Guardian with a completed profile may reject assigned requests.',
          };
        }

        if (!reqSnap.exists) {
          return {
            ok: false as const,
            status: 404,
            code: 'REQUEST_NOT_FOUND',
            error: 'Gate pass request not found.',
          };
        }

        const reqData = reqSnap.data()!;
        if (String(reqData.tgUid || '') !== callerUid) {
          return {
            ok: false as const,
            status: 403,
            code: 'NOT_ASSIGNED_TG',
            error: 'You are not the assigned Teacher Guardian for this request.',
          };
        }

        if (reqData.status !== 'PENDING_TG') {
          return {
            ok: false as const,
            status: 409,
            code: 'REQUEST_NOT_PENDING_TG',
            error: 'This request is no longer pending TG review.',
          };
        }

        const studentUid = String(reqData.studentUid || '').trim();
        const lockRef = studentUid ? db.collection(LOCKS_COL).doc(studentUid) : null;
        const lockSnap = lockRef ? await tx.get(lockRef) : null;

        // All reads completed above — perform atomic full purge below (zero collection queries inside tx)
        tx.delete(reqRef);

        if (
          lockRef &&
          lockSnap &&
          lockSnap.exists &&
          String(lockSnap.data()?.activeRequestId || '') === requestId
        ) {
          tx.delete(lockRef);
        }

        const eventTypes = ['GATE_PASS_CREATED', 'TG_APPROVED', 'HOD_APPROVED'] as const;
        for (const eventType of eventTypes) {
          tx.delete(db.collection(EVENT_LOCKS_COL).doc(`${eventType}_${requestId}`));
          tx.delete(db.collection(NOTIFICATIONS_COL).doc(makeSafeNotifDocId(eventType, requestId)));
        }

        return { ok: true as const };
      });

      if (!outcome.ok) {
        sendRequestError(
          res,
          outcome.status,
          outcome.code,
          outcome.error,
          'POST /api/requests/tg-reject'
        );
        return;
      }

      // Best-effort cleanup for any legacy/custom-ID notification docs tied to this requestId
      // (wrapped in try/catch so missing single-field index on Enterprise Firestore never breaks rejection)
      try {
        const extraNotifSnap = await db
          .collection(NOTIFICATIONS_COL)
          .where('requestId', '==', requestId)
          .limit(20)
          .get();
        if (!extraNotifSnap.empty) {
          const batch = db.batch();
          for (const docSnap of extraNotifSnap.docs) {
            batch.delete(docSnap.ref);
          }
          await batch.commit();
        }
      } catch {
        // Non-fatal: deterministic notification documents were already purged inside the transaction
      }

      res.status(200).json({ ok: true });
    } catch (err) {
      if (isFirestorePermissionDenied(err)) {
        sendRequestError(
          res,
          503,
          'FIRESTORE_PERMISSION_DENIED',
          'Server Firestore access was denied (PERMISSION_DENIED). Grant Cloud Datastore User (roles/datastore.user) to the server service account in your Firebase project IAM.',
          'POST /api/requests/tg-reject',
          err
        );
        return;
      }
      sendRequestError(
        res,
        500,
        'TG_REJECT_FAILED',
        'Failed to reject and purge gate pass request.',
        'POST /api/requests/tg-reject',
        err
      );
    }
  });

  return router;
}
