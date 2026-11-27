import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  runTransaction,
  serverTimestamp,
  onSnapshot,
  Unsubscribe,
  QueryDocumentSnapshot,
  DocumentData,
} from 'firebase/firestore';
import {
  db,
  OperationType,
  handleFirestoreError,
  logFirestoreError,
  timestampToMillis,
} from '../firebase';
import { GatePassRequest, UserRole } from '../types';
import { buildAuditEventDoc } from './auditService';
import { pushService } from './pushService';
import {
  getEstimatedServerNow,
  hasSyncedServerClock,
  isServerClockStale,
  recordServerClockSample,
  syncServerTimeOffset,
} from '../utils/serverTime';

const REQUESTS_COL = 'gatePassRequests';
const LOCKS_COL = 'studentRequestLocks';
const PROFILES_COL = 'studentProfiles';
const TG_DIR_COL = 'tgDirectory';
const AUDIT_COL = 'gatePassAuditEvents';
export const PASS_VALIDITY_MS = 30 * 60 * 1000;
export const EXPIRY_SAFETY_BUFFER_MS = 6000;
const inFlightExpireMap = new Map<string, Promise<boolean>>();

function isNetworkOfflineError(error: unknown): boolean {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error || '').toLowerCase();
  return (
    code === 'unavailable' ||
    msg.includes('unavailable') ||
    msg.includes('client is offline') ||
    msg.includes('failed to fetch') ||
    msg.includes('network')
  );
}

export function generateUniqueGatePassNo(year = new Date().getFullYear()): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `GP${year}-${hex}`;
}

export function generateQrNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const QR_PAYLOAD_REGEX = /^GP1\.([A-Za-z0-9_-]{1,128})\.([a-f0-9]{32})$/;

export function buildGatePassQrPayload(requestId: string, qrNonce: string): string {
  return `GP1.${requestId}.${qrNonce}`;
}

export function parseGatePassQrPayload(
  rawText: string
): { valid: true; requestId: string; qrNonce: string } | { valid: false; reason: string } {
  const trimmed = String(rawText || '').trim();
  const match = QR_PAYLOAD_REGEX.exec(trimmed);
  if (!match) {
    return { valid: false, reason: 'Invalid or unrecognized QR code format.' };
  }
  return {
    valid: true,
    requestId: match[1],
    qrNonce: match[2],
  };
}

export function constantTimeHexEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function isPassLogicallyExpired(
  req: Pick<GatePassRequest, 'status' | 'passActivatedAt' | 'expiresAt'>,
  nowMs = getEstimatedServerNow(),
  bufferMs = 0
): boolean {
  if (req.status !== 'APPROVED_ACTIVE') return false;
  const expiresAt =
    typeof req.expiresAt === 'number' && req.expiresAt > 0
      ? req.expiresAt
      : typeof req.passActivatedAt === 'number' && req.passActivatedAt > 0
      ? req.passActivatedAt + PASS_VALIDITY_MS
      : 0;
  if (!expiresAt) return false;
  return nowMs >= expiresAt + bufferMs;
}

export function getRoleExpiryStaggerMs(role: UserRole): number {
  return role === 'STUDENT' ? 2500 : role === 'TG' ? 6500 : 10500;
}

export function getNextExpiryTriggerDelayMs(
  requests: Pick<GatePassRequest, 'status' | 'passActivatedAt' | 'expiresAt'>[],
  role: UserRole,
  nowMs = getEstimatedServerNow(),
  jitterMs = 0
): number | null {
  let earliestTargetAt: number | null = null;
  const stagger = getRoleExpiryStaggerMs(role) + Math.max(0, jitterMs);

  for (const req of requests) {
    if (req.status !== 'APPROVED_ACTIVE') continue;
    const expiresAt =
      typeof req.expiresAt === 'number' && req.expiresAt > 0
        ? req.expiresAt
        : typeof req.passActivatedAt === 'number' && req.passActivatedAt > 0
        ? req.passActivatedAt + PASS_VALIDITY_MS
        : 0;
    if (!expiresAt) continue;
    const triggerAt = expiresAt + stagger;
    if (earliestTargetAt === null || triggerAt < earliestTargetAt) {
      earliestTargetAt = triggerAt;
    }
  }

  if (earliestTargetAt === null) return null;
  return Math.max(0, earliestTargetAt - nowMs);
}

function dispatchNotificationReliably(
  requestId: string,
  eventType: 'GATE_PASS_CREATED' | 'TG_APPROVED' | 'HOD_APPROVED'
): void {
  void (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await pushService.dispatchGatePassEventNotification(requestId, eventType);
        if (res.ok) return;
      } catch {
        // Retry once on transient failures
      }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 800));
      }
    }
  })();
}

function mapRequestDoc(data: Record<string, unknown>, id: string): GatePassRequest {
  const passActivatedAt = data.passActivatedAt
    ? timestampToMillis(data.passActivatedAt)
    : undefined;
  const expiresAt = passActivatedAt ? passActivatedAt + PASS_VALIDITY_MS : undefined;

  return {
    id: (data.id as string) || id,
    gatePassNo: data.gatePassNo as string,
    studentUid: data.studentUid as string,
    studentName: data.studentName as string,
    studentLoginId: data.studentLoginId as string,
    branch: data.branch as string,
    academicBatch: data.academicBatch as string,
    parentContact: data.parentContact as string,
    photoVersionId: typeof data.photoVersionId === 'string' ? data.photoVersionId : undefined,
    photoUrl: typeof data.photoUrl === 'string' ? data.photoUrl : undefined,
    reason: data.reason as string,
    status: data.status as GatePassRequest['status'],
    createdAt: timestampToMillis(data.createdAt),
    updatedAt: timestampToMillis(data.updatedAt),
    tgUid: data.tgUid as string,
    tgName: data.tgName as string,
    tgDecision: data.tgDecision as GatePassRequest['tgDecision'],
    tgDecidedAt: data.tgDecidedAt ? timestampToMillis(data.tgDecidedAt) : undefined,
    tgRejectionReason: data.tgRejectionReason as string | undefined,
    hodUid: data.hodUid as string | undefined,
    hodName: data.hodName as string | undefined,
    hodDecision: data.hodDecision as GatePassRequest['hodDecision'],
    hodDecidedAt: data.hodDecidedAt ? timestampToMillis(data.hodDecidedAt) : undefined,
    hodRejectionReason: data.hodRejectionReason as string | undefined,
    passActivatedAt,
    expiresAt,
    qrNonce: typeof data.qrNonce === 'string' ? data.qrNonce : undefined,
  };
}

class RequestRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequestRejectedError';
  }
}

export const passService = {
  subscribeRequests(
    uid: string,
    role: UserRole,
    callback: (requests: GatePassRequest[]) => void
  ): Unsubscribe {
    const colRef = collection(db, REQUESTS_COL);

    if (role === 'HOD') {
      const activeMap = new Map<string, GatePassRequest>();
      const recentMap = new Map<string, GatePassRequest>();

      const emitMerged = () => {
        const merged = new Map<string, GatePassRequest>(recentMap);
        for (const [k, v] of activeMap.entries()) {
          merged.set(k, v);
        }
        const list = Array.from(merged.values());
        list.sort((a, b) => b.createdAt - a.createdAt);
        callback(list);
      };

      const activeQ = query(
        colRef,
        where('status', 'in', ['PENDING_TG', 'PENDING_HOD', 'APPROVED_ACTIVE'])
      );
      const recentQ = query(colRef, orderBy('createdAt', 'desc'), limit(100));

      const unsubActive = onSnapshot(
        activeQ,
        (snapshot) => {
          activeMap.clear();
          snapshot.docs.forEach((d) => {
            activeMap.set(d.id, mapRequestDoc(d.data(), d.id));
          });
          emitMerged();
        },
        (error) => {
          logFirestoreError(error, OperationType.LIST, REQUESTS_COL);
        }
      );

      const unsubRecent = onSnapshot(
        recentQ,
        (snapshot) => {
          recentMap.clear();
          snapshot.docs.forEach((d) => {
            recentMap.set(d.id, mapRequestDoc(d.data(), d.id));
          });
          emitMerged();
        },
        (error) => {
          logFirestoreError(error, OperationType.LIST, REQUESTS_COL);
        }
      );

      return () => {
        unsubActive();
        unsubRecent();
      };
    }

    const q =
      role === 'TG'
        ? query(colRef, where('tgUid', '==', uid), orderBy('createdAt', 'desc'), limit(100))
        : query(colRef, where('studentUid', '==', uid), orderBy('createdAt', 'desc'), limit(30));

    return onSnapshot(
      q,
      (snapshot) => {
        const list = snapshot.docs.map((d) => mapRequestDoc(d.data(), d.id));
        list.sort((a, b) => b.createdAt - a.createdAt);
        callback(list);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, REQUESTS_COL);
      }
    );
  },

  async fetchHistoryPage(params: {
    role: UserRole;
    uid: string;
    pageSize?: number;
    cursor?: QueryDocumentSnapshot<DocumentData> | null;
  }): Promise<{
    requests: GatePassRequest[];
    nextCursor: QueryDocumentSnapshot<DocumentData> | null;
    hasMore: boolean;
  }> {
    const pageSize = Math.min(Math.max(params.pageSize || 25, 10), 100);
    const colRef = collection(db, REQUESTS_COL);
    const baseConstraints =
      params.role === 'HOD'
        ? [orderBy('createdAt', 'desc')]
        : params.role === 'TG'
        ? [where('tgUid', '==', params.uid), orderBy('createdAt', 'desc')]
        : [where('studentUid', '==', params.uid), orderBy('createdAt', 'desc')];

    const q = params.cursor
      ? query(colRef, ...baseConstraints, startAfter(params.cursor), limit(pageSize))
      : query(colRef, ...baseConstraints, limit(pageSize));

    try {
      const snap = await getDocs(q);
      const requests = snap.docs.map((d) => mapRequestDoc(d.data(), d.id));
      const nextCursor = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
      return {
        requests,
        nextCursor,
        hasMore: snap.docs.length === pageSize,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, REQUESTS_COL);
    }
  },

  async createRequest(data: {
    studentUid: string;
    studentName: string;
    studentLoginId: string;
    branch: string;
    academicBatch: string;
    parentContact: string;
    photoVersionId?: string;
    photoUrl?: string;
    reason: string;
    tgUid: string;
    tgName: string;
  }): Promise<{ success: boolean; request?: GatePassRequest; error?: string }> {
    const cleanReason = data.reason.trim().slice(0, 250);
    if (cleanReason.length < 5) {
      return {
        success: false,
        error: 'Please provide a specific reason for leaving (at least 5 characters).',
      };
    }

    const lockRef = doc(db, LOCKS_COL, data.studentUid);
    let initialLockSnap;
    try {
      initialLockSnap = await getDoc(lockRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `${LOCKS_COL}/${data.studentUid}`);
    }

    let attemptedAutoExpire = false;

    if (initialLockSnap.exists()) {
      await syncServerTimeOffset(true);

      const lock = initialLockSnap.data();
      let lockStatus = String(lock.status || '');
      const activeRequestId =
        typeof lock.activeRequestId === 'string' ? lock.activeRequestId.trim() : '';
      let activatedMs = lock.passActivatedAt ? timestampToMillis(lock.passActivatedAt) : 0;

      if (activeRequestId && (!activatedMs || lockStatus !== 'APPROVED_ACTIVE')) {
        try {
          const activeReqSnap = await getDoc(doc(db, REQUESTS_COL, activeRequestId));
          if (activeReqSnap.exists()) {
            const reqData = activeReqSnap.data();
            if (typeof reqData?.status === 'string') {
              lockStatus = reqData.status;
            }
            if (!activatedMs && reqData?.passActivatedAt) {
              activatedMs = timestampToMillis(reqData.passActivatedAt);
            }
          }
        } catch {
          // Proceed
        }
      }

      if (lockStatus === 'EXPIRED' && activeRequestId) {
        attemptedAutoExpire = true;
        try {
          await this.expirePass(
            activeRequestId,
            data.studentUid,
            data.studentUid,
            'STUDENT',
            data.studentName,
            { safetyBufferMs: 1000 }
          );
        } catch (err) {
          if (isNetworkOfflineError(err)) {
            return {
              success: false,
              error: 'Unable to reach the server right now. Check your internet connection and try again.',
            };
          }
        }
      } else if (lockStatus === 'APPROVED_ACTIVE' && activatedMs > 0) {
        const expiresAtMs = activatedMs + PASS_VALIDITY_MS;
        const estimatedNow = getEstimatedServerNow();

        if (estimatedNow < expiresAtMs) {
          return {
            success: false,
            error:
              'You already have an unresolved request or an active gate pass. You cannot submit another request until it is resolved or expired.',
          };
        }

        // If the student clicked Submit immediately at 30:00.000–30:01.500, wait out
        // the brief server clock-skew margin so Firestore `request.time >= passActivatedAt + 30m` succeeds.
        const remainingSafetyMs = expiresAtMs + 1500 - estimatedNow;
        if (remainingSafetyMs > 0 && remainingSafetyMs <= 1500) {
          await new Promise((r) => setTimeout(r, remainingSafetyMs));
        }

        attemptedAutoExpire = true;
        try {
          await this.expirePass(
            activeRequestId,
            data.studentUid,
            data.studentUid,
            'STUDENT',
            data.studentName,
            { safetyBufferMs: 1000 }
          );
        } catch (err) {
          if (isNetworkOfflineError(err)) {
            return {
              success: false,
              error: 'Unable to reach the server right now. Check your internet connection and try again.',
            };
          }
        }
      } else {
        return {
          success: false,
          error:
            'You already have an unresolved request or an active gate pass. You cannot submit another request until it is resolved or expired.',
        };
      }
    }

    let createdPassNo = '';
    let createdAuditId = '';
    let transactionStage = 'starting request transaction';
    let createdRequestPayload: GatePassRequest | undefined;

    try {
      await runTransaction(db, async (tx) => {
        transactionStage = 'reading student profile and request lock';
        const profileRef = doc(db, PROFILES_COL, data.studentUid);
        const [lockSnap, profileSnap] = await Promise.all([
          tx.get(lockRef),
          tx.get(profileRef),
        ]);

        if (!profileSnap.exists()) {
          throw new RequestRejectedError(
            'Your student profile must be completed before submitting a gate pass request.'
          );
        }

        const stuProfile = profileSnap.data() as Record<string, unknown>;
        const assignedTgUid = String(stuProfile.assignedTgUid || '').trim();
        if (!assignedTgUid) {
          throw new RequestRejectedError('No assigned Teacher Guardian found on your profile.');
        }

        transactionStage = 'reading assigned Teacher Guardian directory entry';
        const tgDirRef = doc(db, TG_DIR_COL, assignedTgUid);
        const tgDirSnap = await tx.get(tgDirRef);
        if (!tgDirSnap.exists() || tgDirSnap.data()?.active !== true) {
          throw new RequestRejectedError(
            'Your assigned Teacher Guardian is currently unavailable. Contact HOD.'
          );
        }

        if (lockSnap.exists()) {
          throw new RequestRejectedError(
            attemptedAutoExpire
              ? 'Your previous gate pass is finishing expiration on the server. Please tap Submit again in 2 seconds.'
              : 'You already have an unresolved request or an active gate pass. You cannot submit another request until it is resolved or expired.'
          );
        }

        transactionStage = 'checking generated gate pass document ID';
        const year = new Date(getEstimatedServerNow()).getFullYear();
        let candidateNo = generateUniqueGatePassNo(year);
        let reqRef = doc(db, REQUESTS_COL, candidateNo);
        for (let attempt = 0; attempt < 3; attempt++) {
          const existingReqSnap = await tx.get(reqRef);
          if (!existingReqSnap.exists()) break;
          candidateNo = generateUniqueGatePassNo(year);
          reqRef = doc(db, REQUESTS_COL, candidateNo);
        }

        const tgDirData = tgDirSnap.data() as Record<string, unknown>;
        const authoritativeStudentName = String(stuProfile.fullName || '').slice(0, 100);
        const authoritativeTgName = String(tgDirData.fullName || stuProfile.assignedTgName || '').slice(0, 100);
        const candidatePhotoVersionId =
          typeof stuProfile.photoVersionId === 'string'
            ? stuProfile.photoVersionId.trim()
            : '';
        // Keep the client-side fallback contract identical to firestore.rules:
        // only a non-empty, valid Firestore document ID is a usable photo version.
        const authoritativePhotoVersionId =
          candidatePhotoVersionId && /^[a-zA-Z0-9_-]{1,128}$/.test(candidatePhotoVersionId)
            ? candidatePhotoVersionId
            : '';
        const legacyPhotoUrl = String(stuProfile.photoUrl || '');

        const reqPayload: Record<string, unknown> = {
          id: candidateNo,
          gatePassNo: candidateNo,
          studentUid: data.studentUid,
          studentName: authoritativeStudentName,
          studentLoginId: String(stuProfile.loginId || '').slice(0, 128),
          branch: String(stuProfile.branch || '').slice(0, 100),
          academicBatch: String(stuProfile.batchName || '').slice(0, 60),
          parentContact: String(stuProfile.parentContact || '').slice(0, 15),
          ...(authoritativePhotoVersionId
            ? { photoVersionId: authoritativePhotoVersionId }
            : { photoUrl: legacyPhotoUrl }),
          reason: cleanReason,
          status: 'PENDING_TG' as const,
          tgUid: assignedTgUid,
          tgName: authoritativeTgName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        // Firestore evaluates the security rules for all three writes at commit.
        // Keep the stage and all document paths in the error context because a
        // permission-denied response does not identify which write was rejected.
        transactionStage = 'committing gate pass request, student lock, and audit event';
        tx.set(reqRef, reqPayload);
        tx.set(lockRef, {
          studentUid: data.studentUid,
          activeRequestId: candidateNo,
          status: 'PENDING_TG',
          tgUid: assignedTgUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const audit = buildAuditEventDoc({
          requestId: candidateNo,
          actorUid: data.studentUid,
          actorRole: 'STUDENT',
          actorName: authoritativeStudentName || 'Student',
          action: 'REQUEST_CREATED',
          toStatus: 'PENDING_TG',
          metadata: { reason: cleanReason, assignedTg: authoritativeTgName },
        });
        createdAuditId = audit.id;
        tx.set(doc(db, AUDIT_COL, audit.id), audit.payload);

        createdPassNo = candidateNo;
        createdRequestPayload = {
          ...(reqPayload as Omit<GatePassRequest, 'createdAt' | 'updatedAt'>),
          createdAt: getEstimatedServerNow(),
          updatedAt: getEstimatedServerNow(),
        };
      });
    } catch (error) {
      if (error instanceof RequestRejectedError) {
        return { success: false, error: error.message };
      }
      const transactionPaths = [
        `${REQUESTS_COL}/${createdPassNo || 'generated-during-transaction'}`,
        `${LOCKS_COL}/${data.studentUid}`,
        `${AUDIT_COL}/${createdAuditId || 'generated-during-transaction'}`,
      ].join(', ');
      console.error('[GatePass Request] Atomic transaction failed.', {
        stage: transactionStage,
        affectedPaths: transactionPaths,
        firebaseCode:
          error && typeof error === 'object' && 'code' in error
            ? String((error as { code?: unknown }).code || '')
            : undefined,
        // Keep the original SDK error so its stack/code remain inspectable.
        originalError: error,
      });
      handleFirestoreError(
        error,
        OperationType.CREATE,
        `atomic transaction [stage=${transactionStage}; writes=${transactionPaths}]`
      );
    }

    if (createdPassNo) {
      dispatchNotificationReliably(createdPassNo, 'GATE_PASS_CREATED');
    }

    return {
      success: true,
      request: createdRequestPayload,
    };
  },

  async tgApprove(
    requestId: string,
    studentUid: string,
    tgUid: string,
    tgName: string,
    studentName: string
  ): Promise<void> {
    const reqRef = doc(db, REQUESTS_COL, requestId);
    const lockRef = doc(db, LOCKS_COL, studentUid);

    try {
      await runTransaction(db, async (tx) => {
        const [reqSnap, lockSnap] = await Promise.all([tx.get(reqRef), tx.get(lockRef)]);

        if (!reqSnap.exists() || reqSnap.data()?.status !== 'PENDING_TG') {
          throw new RequestRejectedError('This gate pass request is no longer pending TG review.');
        }

        if (reqSnap.data()?.tgUid !== tgUid) {
          throw new RequestRejectedError('You are not the assigned TG for this request.');
        }

        const now = serverTimestamp();
        tx.update(reqRef, {
          status: 'PENDING_HOD',
          tgDecision: 'APPROVED',
          tgDecidedAt: now,
          updatedAt: now,
        });

        if (lockSnap.exists() && lockSnap.data()?.activeRequestId === requestId) {
          tx.update(lockRef, {
            status: 'PENDING_HOD',
            updatedAt: now,
          });
        }

        const cleanTgActorName =
          (tgName || '').trim().slice(0, 100) || 'Teacher Guardian';
        const audit = buildAuditEventDoc({
          requestId,
          actorUid: tgUid,
          actorRole: 'TG',
          actorName: cleanTgActorName,
          action: 'TG_APPROVED',
          fromStatus: 'PENDING_TG',
          toStatus: 'PENDING_HOD',
          metadata: { studentName },
        });
        tx.set(doc(db, AUDIT_COL, audit.id), audit.payload);
      });
    } catch (error) {
      if (error instanceof RequestRejectedError) {
        throw error;
      }
      handleFirestoreError(error, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
    }

    dispatchNotificationReliably(requestId, 'TG_APPROVED');
  },

  async hodApprove(
    requestId: string,
    studentUid: string,
    hodUid: string,
    hodName: string,
    studentName: string
  ): Promise<void> {
    const reqRef = doc(db, REQUESTS_COL, requestId);
    const lockRef = doc(db, LOCKS_COL, studentUid);

    try {
      await runTransaction(db, async (tx) => {
        const [reqSnap, lockSnap] = await Promise.all([tx.get(reqRef), tx.get(lockRef)]);

        if (!reqSnap.exists() || reqSnap.data()?.status !== 'PENDING_HOD') {
          throw new RequestRejectedError('This gate pass request is no longer awaiting HOD approval.');
        }

        const cleanHodName = (hodName || '').trim().slice(0, 100) || 'Dr. Vivek Sharma (HOD)';
        const qrNonce = generateQrNonce();
        const now = serverTimestamp();
        tx.update(reqRef, {
          status: 'APPROVED_ACTIVE',
          hodUid,
          hodName: cleanHodName,
          hodDecision: 'APPROVED',
          hodDecidedAt: now,
          passActivatedAt: now,
          qrNonce,
          updatedAt: now,
        });

        if (lockSnap.exists() && lockSnap.data()?.activeRequestId === requestId) {
          tx.update(lockRef, {
            status: 'APPROVED_ACTIVE',
            passActivatedAt: now,
            updatedAt: now,
          });
        }

        const audit = buildAuditEventDoc({
          requestId,
          actorUid: hodUid,
          actorRole: 'HOD',
          actorName: cleanHodName,
          action: 'HOD_APPROVED',
          fromStatus: 'PENDING_HOD',
          toStatus: 'APPROVED_ACTIVE',
          metadata: { studentName, validityMinutes: 30 },
        });
        tx.set(doc(db, AUDIT_COL, audit.id), audit.payload);
      });

      const refreshed = await getDoc(reqRef).catch(() => null);
      if (refreshed?.exists()) {
        const activatedMs = timestampToMillis(refreshed.data()?.passActivatedAt);
        if (activatedMs > 0) {
          recordServerClockSample(activatedMs);
        }
      }
    } catch (error) {
      if (error instanceof RequestRejectedError) {
        throw error;
      }
      handleFirestoreError(error, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
    }

    dispatchNotificationReliably(requestId, 'HOD_APPROVED');
  },

  async expirePass(
    requestId: string,
    studentUid: string,
    actorUid: string,
    actorRole: UserRole,
    actorName: string,
    options?: { safetyBufferMs?: number }
  ): Promise<boolean> {
    const existingInFlight = inFlightExpireMap.get(requestId);
    if (existingInFlight) {
      return existingInFlight;
    }

    const expirePromise = (async () => {
      if (!hasSyncedServerClock() || isServerClockStale(60_000)) {
        await syncServerTimeOffset(isServerClockStale(60_000));
      }

      const effectiveBufferMs =
        typeof options?.safetyBufferMs === 'number'
          ? Math.max(0, options.safetyBufferMs)
          : EXPIRY_SAFETY_BUFFER_MS;
      const reqRef = doc(db, REQUESTS_COL, requestId);
      const lockRef = doc(db, LOCKS_COL, studentUid);
      const cleanExpireActorName = (actorName || '').trim().slice(0, 100) || 'Portal User';

      const runExpireTx = async (deterministicAuditId: string): Promise<boolean> => {
        let txTransitioned = false;
        await runTransaction(db, async (tx) => {
          const [reqSnap, lockSnap] = await Promise.all([tx.get(reqRef), tx.get(lockRef)]);

          if (reqSnap.exists() && reqSnap.data()?.status === 'EXPIRED') {
            // Reclaim orphaned lock if request is already EXPIRED on the backend
            if (lockSnap.exists() && lockSnap.data()?.activeRequestId === requestId) {
              tx.delete(lockRef);
              txTransitioned = true;
            }
            return;
          }

          if (!reqSnap.exists() || reqSnap.data()?.status !== 'APPROVED_ACTIVE') {
            return;
          }

          const activatedTs = reqSnap.data()?.passActivatedAt;
          if (!activatedTs) {
            return;
          }

          const activatedMs = timestampToMillis(activatedTs);
          if (getEstimatedServerNow() < activatedMs + PASS_VALIDITY_MS + effectiveBufferMs) {
            return;
          }

          tx.update(reqRef, {
            status: 'EXPIRED',
            updatedAt: serverTimestamp(),
          });

          if (lockSnap.exists() && lockSnap.data()?.activeRequestId === requestId) {
            tx.delete(lockRef);
          }

          const audit = buildAuditEventDoc({
            deterministicId: deterministicAuditId,
            requestId,
            actorUid,
            actorRole,
            actorName: cleanExpireActorName,
            action: 'PASS_EXPIRED',
            fromStatus: 'APPROVED_ACTIVE',
            toStatus: 'EXPIRED',
          });
          tx.set(doc(db, AUDIT_COL, audit.id), audit.payload);
          txTransitioned = true;
        });
        return txTransitioned;
      };

      try {
        return await runExpireTx(`audit_expire_${requestId}`);
      } catch (error) {
        const errCode =
          error && typeof error === 'object' && 'code' in error
            ? String((error as { code?: unknown }).code)
            : '';
        if (errCode === 'permission-denied') {
          await syncServerTimeOffset(true);
          await new Promise((r) => setTimeout(r, 1200));
          try {
            const rand = crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
            return await runExpireTx(`audit_expire_${requestId}_${rand}`);
          } catch (retryErr) {
            logFirestoreError(retryErr, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
            return false;
          }
        }
        logFirestoreError(error, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
        return false;
      }
    })();

    inFlightExpireMap.set(requestId, expirePromise);
    try {
      return await expirePromise;
    } finally {
      inFlightExpireMap.delete(requestId);
    }
  },

  async reconcileExpiredPasses(params: {
    requests: GatePassRequest[];
    actorUid: string;
    actorRole: UserRole;
    actorName: string;
    staggerMs?: number;
    maxBatch?: number;
  }): Promise<{ expiredIds: string[]; failedIds: string[] }> {
    if (!hasSyncedServerClock() || isServerClockStale(60_000)) {
      await syncServerTimeOffset(isServerClockStale(60_000));
    }
    const bufferMs =
      typeof params.staggerMs === 'number'
        ? params.staggerMs
        : getRoleExpiryStaggerMs(params.actorRole);
    const now = getEstimatedServerNow();
    const candidates = params.requests
      .filter((r) => isPassLogicallyExpired(r, now, bufferMs))
      .slice(0, params.maxBatch || 15);

    const expiredIds: string[] = [];
    const failedIds: string[] = [];

    for (const req of candidates) {
      const ok = await this.expirePass(
        req.id,
        req.studentUid,
        params.actorUid,
        params.actorRole,
        params.actorName,
        { safetyBufferMs: Math.min(EXPIRY_SAFETY_BUFFER_MS, Math.max(1000, bufferMs)) }
      );
      if (ok) {
        expiredIds.push(req.id);
      } else {
        failedIds.push(req.id);
      }
    }

    return { expiredIds, failedIds };
  },

  async getPassByIdForGuard(requestId: string): Promise<GatePassRequest | null> {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(requestId)) {
      return null;
    }
    const snap = await getDoc(doc(db, REQUESTS_COL, requestId));
    if (!snap.exists()) {
      return null;
    }
    return mapRequestDoc(snap.data(), snap.id);
  },
};
