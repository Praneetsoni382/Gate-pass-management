import crypto from 'node:crypto';
import express from 'express';
import type { Request, Response, Router } from 'express';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import type { Firestore as AdminFirestore } from 'firebase-admin/firestore';
import type { BatchResponse } from 'firebase-admin/messaging';
import { z } from 'zod';
import {
  enforceSharedRateLimit,
  getAdminServices,
  loadAppletConfig,
  resolveAuthoritativeHod,
  verifyAuthoritativeHodCaller,
} from './adminFirebase.js';

function sendPushError(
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
      '[PushAPI]',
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

export type ServerPushEventType = 'GATE_PASS_CREATED' | 'TG_APPROVED' | 'HOD_APPROVED';
export type ServerUserRole = 'HOD' | 'TG' | 'STUDENT';

const DEVICES_COL = 'notificationDevices';
const NOTIFICATIONS_COL = 'notifications';
const PREFS_COL = 'notificationPreferences';
const EVENT_LOCKS_COL = 'notificationEventLocks';
const RATE_LIMITS_COL = 'recoveryRateLimits';
const TEST_PUSH_WINDOW_MS = 15 * 60 * 1000;
const MAX_TEST_PUSH_PER_WINDOW = 5;

export function makeSafePushDocId(prefix: string, raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_');
  return `${prefix}_${cleaned}`.slice(0, 120);
}

export function isValidSafeInternalUrl(url: string): boolean {
  if (typeof url !== 'string') return false;
  if (url.length < 1 || url.length > 256) return false;
  if (!url.startsWith('/') || url.startsWith('//') || url.startsWith('/\\')) return false;
  if (/[\r\n\t\0]/.test(url)) return false;
  const lower = url.toLowerCase();
  if (lower.includes('javascript:') || lower.includes('data:') || lower.includes('vbscript:')) {
    return false;
  }
  return /^\/[a-zA-Z0-9_/?=&.%-]*$/.test(url);
}

export function buildSafeInternalUrl(role: ServerUserRole, requestId: string): string {
  const safeReqId = encodeURIComponent(requestId.replace(/[^a-zA-Z0-9_-]/g, ''));
  if (role === 'TG') {
    return `/?section=PENDING&requestId=${safeReqId}`;
  }
  if (role === 'HOD') {
    return `/?section=HOME&tab=PENDING_APPROVAL&requestId=${safeReqId}`;
  }
  return `/?tab=ACTIVE_PASS&requestId=${safeReqId}`;
}

export function chunkArray<T>(items: T[], size = 500): T[][] {
  if (size <= 0) return [items];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export function isPermanentInvalidTokenError(code?: string): boolean {
  return (
    code === 'messaging/registration-token-not-registered' ||
    code === 'messaging/invalid-registration-token'
  );
}

export function maskTokenPreview(token: string): string {
  if (token.length <= 16) return '****';
  return `${token.slice(0, 8)}...${token.slice(-6)}`;
}

export interface GatePassSnapshotData {
  id: string;
  gatePassNo: string;
  studentUid: string;
  studentName: string;
  branch: string;
  academicBatch: string;
  reason: string;
  status: string;
  tgUid: string;
  tgName: string;
  tgDecision?: string;
  hodUid?: string;
  hodName?: string;
  hodDecision?: string;
  hodOverride?: boolean;
}

export interface DispatchCopyResult {
  recipientRole: ServerUserRole;
  title: string;
  body: string;
  safeInternalUrl: string;
  dedupeKey: string;
}

export function buildGatePassNotificationCopy(
  eventType: ServerPushEventType,
  reqData: GatePassSnapshotData
): DispatchCopyResult {
  const passNo = reqData.gatePassNo || reqData.id;
  const studentName = reqData.studentName || 'Student';
  const branchBatch = [reqData.branch, reqData.academicBatch].filter(Boolean).join(' • ');
  const dedupeKey = `${eventType}_${reqData.id}`;

  if (eventType === 'GATE_PASS_CREATED') {
    const reasonSnippet =
      reqData.reason && reqData.reason.length > 70
        ? `${reqData.reason.slice(0, 67)}...`
        : reqData.reason || '';
    return {
      recipientRole: 'TG',
      title: `New Gate Pass Request (${passNo})`,
      body: `${studentName}${branchBatch ? ` (${branchBatch})` : ''} requested a gate pass${
        reasonSnippet ? `: "${reasonSnippet}"` : '.'
      }`,
      safeInternalUrl: buildSafeInternalUrl('TG', reqData.id),
      dedupeKey,
    };
  }

  if (eventType === 'TG_APPROVED') {
    return {
      recipientRole: 'HOD',
      title: `Gate Pass Pending HOD Approval (${passNo})`,
      body: `TG ${reqData.tgName || 'Teacher Guardian'} approved ${studentName}'s gate pass request.`,
      safeInternalUrl: buildSafeInternalUrl('HOD', reqData.id),
      dedupeKey,
    };
  }

  return {
    recipientRole: 'STUDENT',
    title: `Gate Pass Approved & Active (${passNo})`,
    body: `Approved by HOD${reqData.hodName ? ` (${reqData.hodName})` : ''}. Your digital gate pass is active for 30 minutes.`,
    safeInternalUrl: buildSafeInternalUrl('STUDENT', reqData.id),
    dedupeKey,
  };
}

export interface DispatchEligibilityCheck {
  allowed: boolean;
  reason?: string;
}

export function validateDispatchRequestEligibility(params: {
  eventType: ServerPushEventType;
  callerUid: string;
  callerRole: ServerUserRole;
  callerStatus: string;
  isAuthoritativeHod: boolean;
  reqData: GatePassSnapshotData;
}): DispatchEligibilityCheck {
  const { eventType, callerUid, callerRole, callerStatus, isAuthoritativeHod, reqData } = params;

  if (callerStatus !== 'ACTIVE') {
    return { allowed: false, reason: 'Caller account is not active.' };
  }

  if (eventType === 'GATE_PASS_CREATED') {
    if (callerRole !== 'STUDENT' || reqData.studentUid !== callerUid) {
      return {
        allowed: false,
        reason: 'Only the student who owns this gate pass request may trigger GATE_PASS_CREATED.',
      };
    }
    if (reqData.status !== 'PENDING_TG') {
      return {
        allowed: false,
        reason: `Gate pass ${reqData.id} is in state ${reqData.status}, expected PENDING_TG.`,
      };
    }
    if (!reqData.tgUid) {
      return { allowed: false, reason: 'No assigned TG found on gate pass request.' };
    }
    return { allowed: true };
  }

  if (eventType === 'TG_APPROVED') {
    if (callerRole !== 'TG' || reqData.tgUid !== callerUid) {
      return {
        allowed: false,
        reason: 'Only the assigned TG for this request may trigger TG_APPROVED.',
      };
    }
    if (reqData.status !== 'PENDING_HOD' || reqData.tgDecision !== 'APPROVED') {
      return {
        allowed: false,
        reason: `Gate pass ${reqData.id} is not in TG-approved PENDING_HOD state.`,
      };
    }
    return { allowed: true };
  }

  if (eventType === 'HOD_APPROVED') {
    if (!isAuthoritativeHod || callerRole !== 'HOD') {
      return {
        allowed: false,
        reason: 'Only the verified institutional HOD may trigger HOD_APPROVED.',
      };
    }
    if (
      reqData.status !== 'APPROVED_ACTIVE' ||
      reqData.hodDecision !== 'APPROVED' ||
      (reqData.tgDecision !== 'APPROVED' && reqData.hodOverride !== true)
    ) {
      return {
        allowed: false,
        reason: `Gate pass ${reqData.id} is not in HOD-approved APPROVED_ACTIVE state.`,
      };
    }
    if (!reqData.studentUid) {
      return { allowed: false, reason: 'No student UID found on gate pass request.' };
    }
    return { allowed: true };
  }

  return { allowed: false, reason: 'Unsupported notification event type.' };
}

async function resolveAuthoritativeHodUid(db: AdminFirestore): Promise<string | null> {
  const hod = await resolveAuthoritativeHod(db);
  return hod?.uid || null;
}

async function enforcePushTestRateLimit(db: AdminFirestore, uid: string): Promise<boolean> {
  const limitId = makeSafePushDocId('push_test', uid);
  const ref = db.collection(RATE_LIMITS_COL).doc(limitId);
  const now = Date.now();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.set(ref, {
        id: limitId,
        scope: 'PUSH_TEST',
        count: 1,
        windowStartedAt: now,
        expiresAt: Timestamp.fromMillis(now + TEST_PUSH_WINDOW_MS),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return true;
    }

    const data = snap.data()!;
    const windowStartedAt = Number(data.windowStartedAt || 0);
    const count = Number(data.count || 0);

    if (now - windowStartedAt >= TEST_PUSH_WINDOW_MS) {
      tx.set(ref, {
        id: limitId,
        scope: 'PUSH_TEST',
        count: 1,
        windowStartedAt: now,
        expiresAt: Timestamp.fromMillis(now + TEST_PUSH_WINDOW_MS),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return true;
    }

    if (count >= MAX_TEST_PUSH_PER_WINDOW) {
      return false;
    }

    tx.update(ref, {
      count: count + 1,
      expiresAt: Timestamp.fromMillis((windowStartedAt || now) + TEST_PUSH_WINDOW_MS),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  });
}

async function verifyCallerAuth(req: Request): Promise<
  | {
      ok: true;
      uid: string;
      email: string;
      role: ServerUserRole;
      displayName: string;
      accountStatus: string;
      isAuthoritativeHod: boolean;
      adminRes: Extract<ReturnType<typeof getAdminServices>, { ok: true }>;
    }
  | { ok: false; status: number; code: string; error: string }
> {
  const authHeader = String(req.headers.authorization || '');
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHENTICATED',
      error: 'Missing Authorization Bearer ID token.',
    };
  }

  const adminRes = getAdminServices();
  if (!adminRes.ok) {
    return {
      ok: false,
      status: 503,
      code: adminRes.code,
      error: adminRes.message,
    };
  }

  try {
    const decoded = await adminRes.adminAuth.verifyIdToken(idToken);
    const signInProvider = (decoded.firebase as { sign_in_provider?: string } | undefined)
      ?.sign_in_provider;
    if (signInProvider !== 'password') {
      return {
        ok: false,
        status: 403,
        code: 'INVALID_AUTH_PROVIDER',
        error: 'Institutional email/password authentication is required.',
      };
    }

    const userSnap = await adminRes.db.collection('users').doc(decoded.uid).get();
    if (!userSnap.exists) {
      return {
        ok: false,
        status: 403,
        code: 'USER_NOT_PROVISIONED',
        error: 'Authoritative user record not found.',
      };
    }

    const userData = userSnap.data()!;
    const role = userData.role as ServerUserRole;
    const accountStatus = String(userData.accountStatus || '');
    const email = String(decoded.email || userData.loginId || '')
      .trim()
      .toLowerCase();

    if (accountStatus !== 'ACTIVE') {
      return {
        ok: false,
        status: 403,
        code: 'ACCOUNT_INACTIVE',
        error: 'Your institutional account is not active.',
      };
    }

    let isAuthoritativeHod = false;
    if (role === 'HOD') {
      const hodCheck = await verifyAuthoritativeHodCaller(adminRes, decoded);
      if (!hodCheck.ok) {
        return {
          ok: false,
          status: hodCheck.status,
          code: 'UNAUTHORIZED_HOD',
          error: hodCheck.error,
        };
      }
      isAuthoritativeHod = true;
    }

    return {
      ok: true,
      uid: decoded.uid,
      email,
      role,
      displayName: String(userData.displayName || 'User'),
      accountStatus,
      isAuthoritativeHod,
      adminRes,
    };
  } catch (err) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_ID_TOKEN',
      error: err instanceof Error ? err.message : 'Invalid or expired Firebase ID token.',
    };
  }
}

export async function purgeUserNotificationRecords(
  db: AdminFirestore,
  targetUid: string
): Promise<number> {
  const [devicesSnap, notifsSnap, prefSnap] = await Promise.all([
    db.collection(DEVICES_COL).where('userId', '==', targetUid).get(),
    db.collection(NOTIFICATIONS_COL).where('recipientUserId', '==', targetUid).get(),
    db.collection(PREFS_COL).doc(targetUid).get(),
  ]);

  const refs = [
    ...devicesSnap.docs.map((d) => d.ref),
    ...notifsSnap.docs.map((d) => d.ref),
    ...(prefSnap.exists ? [prefSnap.ref] : []),
  ];

  let count = 0;
  for (const chunk of chunkArray(refs, 400)) {
    const batch = db.batch();
    chunk.forEach((ref) => batch.delete(ref));
    await batch.commit();
    count += chunk.length;
  }
  return count;
}

const registerDeviceSchema = z
  .object({
    deviceId: z.string().trim().min(4).max(96).regex(/^[a-zA-Z0-9_-]+$/),
    fcmToken: z.string().trim().min(20).max(4096),
    platform: z.string().trim().min(1).max(64).default('web'),
    browserName: z.string().trim().min(1).max(64).default('Browser'),
    userAgent: z.string().trim().min(1).max(512).default('Unknown'),
    permissionState: z.enum(['default', 'granted', 'denied', 'unsupported']).default('granted'),
  })
  .strict();

const patchDeviceSchema = z
  .object({
    isActive: z.boolean().optional(),
    permissionState: z.enum(['default', 'granted', 'denied', 'unsupported']).optional(),
    browserName: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

const preferencesSchema = z
  .object({
    inAppEnabled: z.boolean().optional(),
    pushEnabled: z.boolean().optional(),
  })
  .strict();

const dispatchEventSchema = z
  .object({
    requestId: z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    eventType: z.enum(['GATE_PASS_CREATED', 'TG_APPROVED', 'HOD_APPROVED']),
  })
  .strict();

export function createPushRouter(): Router {
  const router = express.Router();

  // 1. Public Web Push Configuration (public keys only — never private keys/secrets or Admin SDK)
  router.get('/config', (_req: Request, res: Response) => {
    try {
      const appletConfig = loadAppletConfig();
      const rawVapidKey = (
        process.env.VITE_FIREBASE_VAPID_KEY ||
        process.env.FIREBASE_WEB_VAPID_KEY ||
        appletConfig.vapidKey ||
        ''
      )
        .trim()
        .replace(/^["']+|["']+$/g, '');

      const vapidKeyConfigured = Boolean(rawVapidKey);
      const vapidKeyValid = vapidKeyConfigured && /^B[A-Za-z0-9_-]{80,96}$/.test(rawVapidKey);
      const configured = Boolean(
        appletConfig.projectId && appletConfig.messagingSenderId && vapidKeyValid
      );

      res.status(200).json({
        success: true,
        ok: true,
        configured,
        projectId: appletConfig.projectId,
        messagingSenderId: appletConfig.messagingSenderId,
        vapidKeyConfigured,
        vapidKeyValid,
        vapidKey: rawVapidKey,
        ...(!vapidKeyConfigured
          ? {
              diagnostic:
                'Public Web Push VAPID key is not set (configure VITE_FIREBASE_VAPID_KEY or FIREBASE_WEB_VAPID_KEY).',
            }
          : !vapidKeyValid
          ? {
              diagnostic:
                'Public Web Push VAPID key format looks invalid (expected ~87-char Base64URL public key starting with "B").',
            }
          : {}),
        firebaseConfig: {
          projectId: appletConfig.projectId,
          appId: appletConfig.appId,
          apiKey: appletConfig.apiKey,
          authDomain: appletConfig.authDomain,
          storageBucket: appletConfig.storageBucket || '',
          messagingSenderId: appletConfig.messagingSenderId,
        },
      });
    } catch (err) {
      sendPushError(
        res,
        500,
        'PUSH_CONFIGURATION_ERROR',
        'Push configuration is temporarily unavailable.',
        'GET /api/push/config',
        err
      );
    }
  });

  // 2. Register or refresh device FCM token exclusively for verified caller (enforces multi-account rebinding)
  router.post('/register', async (req: Request, res: Response) => {
    const caller = await verifyCallerAuth(req);
    if (!caller.ok) {
      sendPushError(res, caller.status, caller.code, caller.error, 'POST /api/push/register');
      return;
    }

    const parsed = registerDeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid push device registration payload.' });
      return;
    }

    const { deviceId, fcmToken, platform, browserName, userAgent, permissionState } = parsed.data;
    const { db } = caller.adminRes;
    const docId = makeSafePushDocId(caller.uid, deviceId);
    const targetRef = db.collection(DEVICES_COL).doc(docId);

    try {
      const regAllowed = await enforceSharedRateLimit(
        db,
        makeSafePushDocId('push_reg', caller.uid),
        'PUSH_REGISTER',
        20
      );
      if (!regAllowed) {
        res.status(429).json({
          error: 'Too many device push registration updates. Please try again in a few minutes.',
        });
        return;
      }

      // Deactivate any active bindings for this same FCM token or browser deviceId belonging to another user
      const [byTokenSnap, byDeviceSnap] = await Promise.all([
        db.collection(DEVICES_COL).where('fcmToken', '==', fcmToken).get(),
        db.collection(DEVICES_COL).where('deviceId', '==', deviceId).get(),
      ]);

      const batch = db.batch();
      const staleIds = new Set<string>();
      for (const snap of [...byTokenSnap.docs, ...byDeviceSnap.docs]) {
        if (snap.id === docId) continue;
        const d = snap.data();
        if (d.isActive && !staleIds.has(snap.id)) {
          staleIds.add(snap.id);
          batch.update(snap.ref, {
            isActive: false,
            deactivatedReason:
              d.userId === caller.uid ? 'REPLACED_BY_NEW_REGISTRATION' : 'ACCOUNT_SWITCH_REBOUND',
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
      }

      const existingTarget = await targetRef.get();
      if (existingTarget.exists) {
        batch.update(targetRef, {
          userId: caller.uid,
          role: caller.role,
          deviceId,
          fcmToken,
          tokenPreview: maskTokenPreview(fcmToken),
          platform: platform.slice(0, 64),
          browserName: browserName.slice(0, 64),
          userAgent: userAgent.slice(0, 512),
          permissionState,
          isActive: true,
          deactivatedReason: FieldValue.delete(),
          lastSeenAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        batch.set(targetRef, {
          id: docId,
          userId: caller.uid,
          role: caller.role,
          deviceId,
          fcmToken,
          tokenPreview: maskTokenPreview(fcmToken),
          platform: platform.slice(0, 64),
          browserName: browserName.slice(0, 64),
          userAgent: userAgent.slice(0, 512),
          permissionState,
          isActive: true,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          lastSeenAt: FieldValue.serverTimestamp(),
        });
      }

      await batch.commit();

      res.json({
        success: true,
        ok: true,
        deviceRecordId: docId,
        deviceId,
        role: caller.role,
        reboundPreviousAccounts: staleIds.size,
      });
    } catch (err) {
      sendPushError(
        res,
        500,
        'PUSH_REGISTER_FAILED',
        'Failed to register push device on the server.',
        'POST /api/push/register',
        err
      );
    }
  });

  // 3. List only caller's own registered devices (token value never returned raw)
  router.get('/devices', async (req: Request, res: Response) => {
    const caller = await verifyCallerAuth(req);
    if (!caller.ok) {
      sendPushError(res, caller.status, caller.code, caller.error, 'GET /api/push/devices');
      return;
    }

    try {
      const snap = await caller.adminRes.db
        .collection(DEVICES_COL)
        .where('userId', '==', caller.uid)
        .get();

      const devices = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            userId: data.userId,
            role: data.role,
            deviceId: data.deviceId,
            tokenPreview: data.tokenPreview || maskTokenPreview(String(data.fcmToken || '')),
            platform: data.platform || 'web',
            browserName: data.browserName || 'Browser',
            userAgent: data.userAgent || '',
            permissionState: data.permissionState || 'default',
            isActive: Boolean(data.isActive),
            deactivatedReason: data.deactivatedReason,
            createdAt: data.createdAt?.toMillis?.() ?? Date.now(),
            updatedAt: data.updatedAt?.toMillis?.() ?? Date.now(),
            lastSeenAt: data.lastSeenAt?.toMillis?.() ?? Date.now(),
            lastSuccessfulSendAt: data.lastSuccessfulSendAt?.toMillis?.(),
            lastErrorAt: data.lastErrorAt?.toMillis?.(),
            lastErrorCode: data.lastErrorCode,
          };
        })
        .sort((a, b) => b.lastSeenAt - a.lastSeenAt);

      res.json({ success: true, ok: true, devices });
    } catch (err) {
      sendPushError(
        res,
        500,
        'PUSH_DEVICES_LIST_FAILED',
        'Failed to load registered push devices.',
        'GET /api/push/devices',
        err
      );
    }
  });

  // 4. Update caller's own device metadata/status
  router.patch('/devices/:deviceId', async (req: Request, res: Response) => {
    const caller = await verifyCallerAuth(req);
    if (!caller.ok) {
      sendPushError(res, caller.status, caller.code, caller.error, 'PATCH /api/push/devices/:deviceId');
      return;
    }

    const rawDeviceId = String(req.params.deviceId || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,96}$/.test(rawDeviceId)) {
      res.status(400).json({ error: 'Invalid device ID.' });
      return;
    }

    const parsed = patchDeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid device update payload.' });
      return;
    }

    const docId = makeSafePushDocId(caller.uid, rawDeviceId);
    const ref = caller.adminRes.db.collection(DEVICES_COL).doc(docId);

    try {
      const snap = await ref.get();
      if (!snap.exists || snap.data()?.userId !== caller.uid) {
        res.status(404).json({ error: 'Device record not found for current user.' });
        return;
      }

      const updates: Record<string, unknown> = {
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (typeof parsed.data.isActive === 'boolean') updates.isActive = parsed.data.isActive;
      if (parsed.data.permissionState) updates.permissionState = parsed.data.permissionState;
      if (parsed.data.browserName) updates.browserName = parsed.data.browserName;

      await ref.update(updates);
      res.json({ success: true, ok: true });
    } catch (err) {
      sendPushError(
        res,
        500,
        'PUSH_DEVICE_UPDATE_FAILED',
        'Failed to update push device.',
        'PATCH /api/push/devices/:deviceId',
        err
      );
    }
  });

  // 5. Deactivate caller's device token on logout / disconnect
  router.delete('/devices/:deviceId', async (req: Request, res: Response) => {
    const caller = await verifyCallerAuth(req);
    if (!caller.ok) {
      sendPushError(res, caller.status, caller.code, caller.error, 'DELETE /api/push/devices/:deviceId');
      return;
    }

    const rawDeviceId = String(req.params.deviceId || '').trim();
    if (!/^[a-zA-Z0-9_-]{4,96}$/.test(rawDeviceId)) {
      res.status(400).json({ error: 'Invalid device ID.' });
      return;
    }

    const docId = makeSafePushDocId(caller.uid, rawDeviceId);
    const ref = caller.adminRes.db.collection(DEVICES_COL).doc(docId);

    try {
      const snap = await ref.get();
      if (!snap.exists) {
        res.json({ success: true, ok: true, deactivated: false });
        return;
      }
      if (snap.data()?.userId !== caller.uid) {
        res.status(403).json({ error: 'Cannot remove a device owned by another user.' });
        return;
      }
      await ref.update({
        isActive: false,
        deactivatedReason: 'USER_LOGOUT_OR_REMOVED',
        updatedAt: FieldValue.serverTimestamp(),
      });
      res.json({ success: true, ok: true, deactivated: true });
    } catch (err) {
      sendPushError(
        res,
        500,
        'PUSH_DEVICE_DELETE_FAILED',
        'Failed to deactivate push device.',
        'DELETE /api/push/devices/:deviceId',
        err
      );
    }
  });

  // 6. Get & Update Notification Preferences (authenticated user only)
  router.get('/preferences', async (req: Request, res: Response) => {
    const caller = await verifyCallerAuth(req);
    if (!caller.ok) {
      sendPushError(res, caller.status, caller.code, caller.error, 'GET /api/push/preferences');
      return;
    }

    try {
      const snap = await caller.adminRes.db.collection(PREFS_COL).doc(caller.uid).get();
      const data = snap.exists ? snap.data()! : {};
      res.json({
        success: true,
        ok: true,
        preferences: {
          uid: caller.uid,
          inAppEnabled: data.inAppEnabled !== false,
          pushEnabled: data.pushEnabled !== false,
          updatedAt: data.updatedAt?.toMillis?.() ?? Date.now(),
        },
      });
    } catch (err) {
      sendPushError(
        res,
        500,
        'PUSH_PREFERENCES_LOAD_FAILED',
        'Failed to load notification preferences.',
        'GET /api/push/preferences',
        err
      );
    }
  });

  router.patch('/preferences', async (req: Request, res: Response) => {
    const caller = await verifyCallerAuth(req);
    if (!caller.ok) {
      sendPushError(res, caller.status, caller.code, caller.error, 'PATCH /api/push/preferences');
      return;
    }

    const parsed = preferencesSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid notification preferences payload.' });
      return;
    }

    const ref = caller.adminRes.db.collection(PREFS_COL).doc(caller.uid);
    try {
      const snap = await ref.get();
      const current = snap.exists ? snap.data()! : {};
      const next = {
        uid: caller.uid,
        inAppEnabled: parsed.data.inAppEnabled ?? current.inAppEnabled !== false,
        pushEnabled: parsed.data.pushEnabled ?? current.pushEnabled !== false,
        updatedAt: FieldValue.serverTimestamp(),
      };
      await ref.set(next, { merge: true });
      res.json({
        success: true,
        ok: true,
        preferences: {
          uid: caller.uid,
          inAppEnabled: next.inAppEnabled,
          pushEnabled: next.pushEnabled,
          updatedAt: Date.now(),
        },
      });
    } catch (err) {
      sendPushError(
        res,
        500,
        'PUSH_PREFERENCES_SAVE_FAILED',
        'Failed to save notification preferences.',
        'PATCH /api/push/preferences',
        err
      );
    }
  });

  // 7. Authenticated Self-Test Push (strictly targets caller's own active tokens)
  router.post('/test', async (req: Request, res: Response) => {
    const caller = await verifyCallerAuth(req);
    if (!caller.ok) {
      sendPushError(res, caller.status, caller.code, caller.error, 'POST /api/push/test');
      return;
    }

    const { db, messaging } = caller.adminRes;

    try {
      const allowed = await enforcePushTestRateLimit(db, caller.uid);
      if (!allowed) {
        res.status(429).json({
          error: 'Self-test push limit reached. Please wait 15 minutes before testing again.',
        });
        return;
      }

      const devicesSnap = await db
        .collection(DEVICES_COL)
        .where('userId', '==', caller.uid)
        .where('isActive', '==', true)
        .get();

      const activeDocs = devicesSnap.docs.filter(
        (d) => typeof d.data().fcmToken === 'string' && d.data().fcmToken.length >= 20
      );

      if (activeDocs.length === 0) {
        res.json({
          ok: true,
          sentCount: 0,
          failureCount: 0,
          status: 'NO_ACTIVE_DEVICES',
          message: 'No active browser push tokens registered for your account yet.',
        });
        return;
      }

      const tokenEntries = activeDocs.map((d) => ({
        ref: d.ref,
        token: String(d.data().fcmToken),
      }));

      const safeUrl =
        caller.role === 'HOD'
          ? '/?section=HOME'
          : caller.role === 'TG'
          ? '/?section=PENDING'
          : '/?tab=ACTIVE_PASS';

      const dedupeKey = `SELF_TEST_${caller.uid}_${Date.now()}`;
      let sentCount = 0;
      let failureCount = 0;

      for (const chunk of chunkArray(tokenEntries, 500)) {
        const resp: BatchResponse = await messaging.sendEachForMulticast({
          tokens: chunk.map((c) => c.token),
          data: {
            eventType: 'SELF_TEST',
            title: 'SISTec Gate Pass — Push Notifications Active',
            body: `Push notifications are working cleanly for your ${caller.role} account.`,
            safeInternalUrl: safeUrl,
            recipientRole: caller.role,
            dedupeKey,
            sentAt: String(Date.now()),
          },
          webpush: {
            headers: {
              Urgency: 'high',
              TTL: '300',
            },
          },
        });

        sentCount += resp.successCount;
        failureCount += resp.failureCount;

        const updateBatch = db.batch();
        resp.responses.forEach((r, idx) => {
          const item = chunk[idx];
          if (r.success) {
            updateBatch.update(item.ref, {
              lastSuccessfulSendAt: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp(),
            });
          } else {
            const errCode = r.error?.code || 'unknown';
            const deactivate = isPermanentInvalidTokenError(errCode);
            updateBatch.update(item.ref, {
              ...(deactivate
                ? { isActive: false, deactivatedReason: errCode }
                : {}),
              lastErrorAt: FieldValue.serverTimestamp(),
              lastErrorCode: errCode,
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
        });
        await updateBatch.commit();
      }

      res.json({
        success: true,
        ok: true,
        sentCount,
        failureCount,
        status: sentCount > 0 ? 'SENT' : 'FAILED',
      });
    } catch (err) {
      sendPushError(
        res,
        500,
        'PUSH_SELF_TEST_FAILED',
        'Failed to send self-test push notification.',
        'POST /api/push/test',
        err
      );
    }
  });

  // 8. Authoritative Role-Based Event Notification Dispatcher (No Client Recipient Trust)
  router.post('/dispatch-event', async (req: Request, res: Response) => {
    const caller = await verifyCallerAuth(req);
    if (!caller.ok) {
      sendPushError(res, caller.status, caller.code, caller.error, 'POST /api/push/dispatch-event');
      return;
    }

    const parsed = dispatchEventSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid event payload. Only requestId and eventType are accepted.',
      });
      return;
    }

    const { requestId, eventType } = parsed.data;
    const { db, messaging } = caller.adminRes;

    try {
      const dispatchLimit =
        caller.role === 'HOD' ? 500 : caller.role === 'TG' ? 250 : 40;
      const dispatchAllowed = await enforceSharedRateLimit(
        db,
        makeSafePushDocId('push_disp', caller.uid),
        'PUSH_DISPATCH',
        dispatchLimit
      );
      if (!dispatchAllowed) {
        res.status(429).json({
          error: 'Notification dispatch rate limit exceeded. Please wait before retrying.',
        });
        return;
      }

      const reqSnap = await db.collection('gatePassRequests').doc(requestId).get();
      if (!reqSnap.exists) {
        res.status(404).json({ error: 'Authoritative gate pass request record not found.' });
        return;
      }

      const raw = reqSnap.data()!;
      const reqData: GatePassSnapshotData = {
        id: String(raw.id || reqSnap.id),
        gatePassNo: String(raw.gatePassNo || reqSnap.id),
        studentUid: String(raw.studentUid || ''),
        studentName: String(raw.studentName || ''),
        branch: String(raw.branch || ''),
        academicBatch: String(raw.academicBatch || ''),
        reason: String(raw.reason || ''),
        status: String(raw.status || ''),
        tgUid: String(raw.tgUid || ''),
        tgName: String(raw.tgName || ''),
        tgDecision: typeof raw.tgDecision === 'string' ? raw.tgDecision : undefined,
        hodUid: typeof raw.hodUid === 'string' ? raw.hodUid : undefined,
        hodName: typeof raw.hodName === 'string' ? raw.hodName : undefined,
        hodDecision: typeof raw.hodDecision === 'string' ? raw.hodDecision : undefined,
        hodOverride: typeof raw.hodOverride === 'boolean' ? raw.hodOverride : undefined,
      };

      const eligibility = validateDispatchRequestEligibility({
        eventType,
        callerUid: caller.uid,
        callerRole: caller.role,
        callerStatus: caller.accountStatus,
        isAuthoritativeHod: caller.isAuthoritativeHod,
        reqData,
      });

      if (!eligibility.allowed) {
        res.status(403).json({
          error: eligibility.reason || 'Caller or request state is not eligible for this event.',
        });
        return;
      }

      // Derive the SINGLE authoritative recipient UID from server-side Firestore records
      let recipientUserId = '';
      if (eventType === 'GATE_PASS_CREATED') {
        const tgUserSnap = await db.collection('users').doc(reqData.tgUid).get();
        if (
          !tgUserSnap.exists ||
          tgUserSnap.data()?.role !== 'TG' ||
          tgUserSnap.data()?.accountStatus !== 'ACTIVE'
        ) {
          res.status(409).json({ error: 'Assigned Teacher Guardian account is not active.' });
          return;
        }
        recipientUserId = reqData.tgUid;
      } else if (eventType === 'TG_APPROVED') {
        const hodUid = await resolveAuthoritativeHodUid(db);
        if (!hodUid) {
          res.status(409).json({ error: 'Authoritative active HOD account not found.' });
          return;
        }
        recipientUserId = hodUid;
      } else {
        const stuUserSnap = await db.collection('users').doc(reqData.studentUid).get();
        if (
          !stuUserSnap.exists ||
          stuUserSnap.data()?.role !== 'STUDENT' ||
          stuUserSnap.data()?.accountStatus !== 'ACTIVE'
        ) {
          res.status(409).json({ error: 'Concerned student account is not active.' });
          return;
        }
        recipientUserId = reqData.studentUid;
      }

      const copy = buildGatePassNotificationCopy(eventType, reqData);
      if (!isValidSafeInternalUrl(copy.safeInternalUrl)) {
        res.status(500).json({ error: 'Generated internal notification URL failed safety validation.' });
        return;
      }

      const notificationId = makeSafePushDocId('notif', copy.dedupeKey);
      const lockRef = db.collection(EVENT_LOCKS_COL).doc(copy.dedupeKey);
      const notifRef = db.collection(NOTIFICATIONS_COL).doc(notificationId);
      const prefSnap = await db.collection(PREFS_COL).doc(recipientUserId).get();
      const pushPrefEnabled = !prefSnap.exists || prefSnap.data()?.pushEnabled !== false;
      const inAppPrefEnabled = !prefSnap.exists || prefSnap.data()?.inAppEnabled !== false;

      // Atomic idempotency claim + retry-safe delivery tracking inside Firestore transaction
      const claimNowMs = Date.now();
      const txResult = await db.runTransaction(async (tx) => {
        const lockSnap = await tx.get(lockRef);
        if (lockSnap.exists) {
          const lockData = lockSnap.data()!;
          const deliveryState = String(lockData.deliveryState || 'COMPLETED');
          const claimUpdatedAt = Number(lockData.claimUpdatedAt || 0);
          const alreadyDelivered = Array.isArray(lockData.deliveredDeviceIds)
            ? (lockData.deliveredDeviceIds as string[])
            : [];

          if (deliveryState === 'COMPLETED' || deliveryState === 'SKIPPED') {
            return { deduplicated: true, deliveredDeviceIds: alreadyDelivered };
          }
          if (deliveryState === 'PROCESSING' && claimNowMs - claimUpdatedAt < 25_000) {
            return { deduplicated: true, deliveredDeviceIds: alreadyDelivered };
          }

          tx.update(lockRef, {
            deliveryState: pushPrefEnabled ? 'PROCESSING' : 'SKIPPED',
            claimUpdatedAt: claimNowMs,
          });
          return { deduplicated: false, deliveredDeviceIds: alreadyDelivered };
        }

        tx.set(lockRef, {
          id: copy.dedupeKey,
          eventType,
          requestId: reqData.id,
          recipientUserId,
          recipientRole: copy.recipientRole,
          notificationId,
          deliveryState: pushPrefEnabled ? 'PROCESSING' : 'SKIPPED',
          deliveredDeviceIds: [],
          claimUpdatedAt: claimNowMs,
          createdAt: FieldValue.serverTimestamp(),
        });

        if (inAppPrefEnabled) {
          tx.set(notifRef, {
            id: notificationId,
            recipientUserId,
            recipientRole: copy.recipientRole,
            actorUserId: caller.uid,
            actorRole: caller.role,
            actorName: caller.displayName.slice(0, 100),
            eventType,
            requestId: reqData.id,
            gatePassNo: reqData.gatePassNo,
            title: copy.title.slice(0, 160),
            body: copy.body.slice(0, 500),
            safeInternalUrl: copy.safeInternalUrl,
            read: false,
            fcmStatus: pushPrefEnabled ? 'PENDING' : 'SKIPPED',
            fcmSentCount: 0,
            fcmFailureCount: 0,
            dedupeKey: copy.dedupeKey,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
        }

        return { deduplicated: false, deliveredDeviceIds: [] as string[] };
      });

      if (txResult.deduplicated) {
        res.json({
          ok: true,
          deduplicated: true,
          notificationId,
          recipientUserId,
          recipientRole: copy.recipientRole,
        });
        return;
      }

      if (!pushPrefEnabled) {
        res.json({
          ok: true,
          deduplicated: false,
          notificationId,
          recipientUserId,
          recipientRole: copy.recipientRole,
          fcmStatus: 'SKIPPED',
          sentCount: 0,
          failureCount: 0,
        });
        return;
      }

      const deliveredSet = new Set<string>(txResult.deliveredDeviceIds);

      // Fetch ONLY the single resolved recipient's active device tokens not already delivered
      const devicesSnap = await db
        .collection(DEVICES_COL)
        .where('userId', '==', recipientUserId)
        .where('isActive', '==', true)
        .get();

      const uniqueTokenMap = new Map<string, FirebaseFirestore.DocumentReference>();
      for (const docSnap of devicesSnap.docs) {
        if (deliveredSet.has(docSnap.id)) continue;
        const d = docSnap.data();
        if (d.userId !== recipientUserId || d.role !== copy.recipientRole) continue;
        const token = typeof d.fcmToken === 'string' ? d.fcmToken.trim() : '';
        if (token.length >= 20 && !uniqueTokenMap.has(token)) {
          uniqueTokenMap.set(token, docSnap.ref);
        }
      }

      const targetEntries = Array.from(uniqueTokenMap.entries()).map(([token, ref]) => ({
        token,
        ref,
      }));

      if (targetEntries.length === 0) {
        await lockRef.update({ deliveryState: 'COMPLETED', claimUpdatedAt: Date.now() }).catch(() => {});
        if (inAppPrefEnabled && deliveredSet.size === 0) {
          await notifRef.update({
            fcmStatus: 'NO_ACTIVE_DEVICES',
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        res.json({
          ok: true,
          deduplicated: false,
          notificationId,
          recipientUserId,
          recipientRole: copy.recipientRole,
          fcmStatus: deliveredSet.size > 0 ? 'SENT' : 'NO_ACTIVE_DEVICES',
          sentCount: 0,
          failureCount: 0,
        });
        return;
      }

      let sentCount = 0;
      let failureCount = 0;
      let retryableFailureCount = 0;
      const errorCodes = new Set<string>();

      try {
        for (const chunk of chunkArray(targetEntries, 500)) {
          const batchResp: BatchResponse = await messaging.sendEachForMulticast({
            tokens: chunk.map((c) => c.token),
            data: {
              notificationId,
              eventType,
              requestId: reqData.id,
              gatePassNo: reqData.gatePassNo,
              title: copy.title,
              body: copy.body,
              safeInternalUrl: copy.safeInternalUrl,
              recipientRole: copy.recipientRole,
              dedupeKey: copy.dedupeKey,
              sentAt: String(Date.now()),
            },
            webpush: {
              headers: {
                Urgency: 'high',
                TTL: '1800',
              },
            },
          });

          sentCount += batchResp.successCount;
          failureCount += batchResp.failureCount;

          const devBatch = db.batch();
          batchResp.responses.forEach((r, idx) => {
            const entry = chunk[idx];
            if (r.success) {
              deliveredSet.add(entry.ref.id);
              devBatch.update(entry.ref, {
                lastSuccessfulSendAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp(),
              });
            } else {
              const errCode = r.error?.code || 'unknown';
              errorCodes.add(errCode);
              const deactivate = isPermanentInvalidTokenError(errCode);
              if (!deactivate) {
                retryableFailureCount += 1;
              }
              devBatch.update(entry.ref, {
                ...(deactivate
                  ? { isActive: false, deactivatedReason: errCode }
                  : {}),
                lastErrorAt: FieldValue.serverTimestamp(),
                lastErrorCode: errCode,
                updatedAt: FieldValue.serverTimestamp(),
              });
            }
          });
          await devBatch.commit();
        }
      } catch (sendErr) {
        await lockRef
          .update({
            deliveryState: 'RETRYABLE',
            deliveredDeviceIds: Array.from(deliveredSet),
            claimUpdatedAt: Date.now(),
          })
          .catch(() => {});
        throw sendErr;
      }

      const finalStatus =
        sentCount > 0 && failureCount === 0
          ? 'SENT'
          : sentCount > 0 && failureCount > 0
          ? 'PARTIAL_FAILURE'
          : 'FAILED';

      await lockRef
        .update({
          deliveryState: retryableFailureCount > 0 ? 'RETRYABLE' : 'COMPLETED',
          deliveredDeviceIds: Array.from(deliveredSet),
          claimUpdatedAt: Date.now(),
        })
        .catch(() => {});

      if (inAppPrefEnabled) {
        await notifRef.update({
          fcmStatus: finalStatus,
          fcmSentCount: sentCount,
          fcmFailureCount: failureCount,
          ...(errorCodes.size > 0
            ? { fcmErrorSummary: Array.from(errorCodes).join(', ').slice(0, 200) }
            : {}),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      res.json({
        ok: true,
        deduplicated: false,
        notificationId,
        recipientUserId,
        recipientRole: copy.recipientRole,
        fcmStatus: finalStatus,
        sentCount,
        failureCount,
      });
    } catch (err) {
      sendPushError(
        res,
        500,
        'PUSH_DISPATCH_FAILED',
        'Failed to dispatch gate pass notification.',
        'POST /api/push/dispatch-event',
        err
      );
    }
  });

  return router;
}
