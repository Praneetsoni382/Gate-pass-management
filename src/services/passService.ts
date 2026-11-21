import {
  collection,
  doc,
  getDoc,
  query,
  where,
  orderBy,
  limit,
  runTransaction,
  serverTimestamp,
  onSnapshot,
  Unsubscribe,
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

const REQUESTS_COL = 'gatePassRequests';
const LOCKS_COL = 'studentRequestLocks';
const PROFILES_COL = 'studentProfiles';
const TG_DIR_COL = 'tgDirectory';
const AUDIT_COL = 'gatePassAuditEvents';
const PASS_VALIDITY_MS = 30 * 60 * 1000;

export function generateUniqueGatePassNo(year = new Date().getFullYear()): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `GP${year}-${hex}`;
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
        // Retry once on transient network/server failures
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
    photoUrl: data.photoUrl as string,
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
        where('status', 'in', ['PENDING_TG', 'PENDING_HOD', 'APPROVED_ACTIVE']),
        limit(250)
      );
      const recentQ = query(colRef, orderBy('createdAt', 'desc'), limit(300));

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
        ? query(colRef, where('tgUid', '==', uid), orderBy('createdAt', 'desc'), limit(200))
        : query(colRef, where('studentUid', '==', uid), orderBy('createdAt', 'desc'), limit(50));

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

  async createRequest(data: {
    studentUid: string;
    studentName: string;
    studentLoginId: string;
    branch: string;
    academicBatch: string;
    parentContact: string;
    photoUrl: string;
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

    if (initialLockSnap.exists()) {
      const lock = initialLockSnap.data();
      const lockStatus = lock.status as string;
      const activatedMs = lock.passActivatedAt ? timestampToMillis(lock.passActivatedAt) : 0;

      if (
        lockStatus === 'APPROVED_ACTIVE' &&
        activatedMs > 0 &&
        Date.now() >= activatedMs + PASS_VALIDITY_MS + 4000
      ) {
        try {
          await this.expirePass(
            lock.activeRequestId,
            data.studentUid,
            data.studentUid,
            'STUDENT',
            data.studentName
          );
        } catch {
          return {
            success: false,
            error:
              'Your previous gate pass is finalizing expiration on the server. Please wait a few seconds and submit again.',
          };
        }
      } else if (
        lockStatus === 'APPROVED_ACTIVE' &&
        activatedMs > 0 &&
        Date.now() >= activatedMs + PASS_VALIDITY_MS
      ) {
        return {
          success: false,
          error:
            'Your previous gate pass is finalizing expiration on the server. Please wait 5 seconds and submit again.',
        };
      } else {
        return {
          success: false,
          error:
            'You already have an unresolved request or an active gate pass. You cannot submit another request until it is resolved or expired.',
        };
      }
    }

    let createdPassNo = '';
    let createdRequestPayload: GatePassRequest | undefined;

    try {
      await runTransaction(db, async (tx) => {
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

        const tgDirRef = doc(db, TG_DIR_COL, assignedTgUid);
        const tgDirSnap = await tx.get(tgDirRef);
        if (!tgDirSnap.exists() || tgDirSnap.data()?.active !== true) {
          throw new RequestRejectedError(
            'Your assigned Teacher Guardian is currently unavailable. Contact HOD.'
          );
        }

        if (lockSnap.exists()) {
          throw new RequestRejectedError(
            'You already have an unresolved request or an active gate pass. You cannot submit another request until it is resolved or expired.'
          );
        }

        const year = new Date().getFullYear();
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

        const reqPayload = {
          id: candidateNo,
          gatePassNo: candidateNo,
          studentUid: data.studentUid,
          studentName: authoritativeStudentName,
          studentLoginId: String(stuProfile.loginId || '').slice(0, 128),
          branch: String(stuProfile.branch || '').slice(0, 100),
          academicBatch: String(stuProfile.batchName || '').slice(0, 60),
          parentContact: String(stuProfile.parentContact || '').slice(0, 15),
          photoUrl: String(stuProfile.photoUrl || ''),
          reason: cleanReason,
          status: 'PENDING_TG' as const,
          tgUid: assignedTgUid,
          tgName: authoritativeTgName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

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
          metadata: { reason: reqPayload.reason, assignedTg: reqPayload.tgName },
        });
        tx.set(doc(db, AUDIT_COL, audit.id), audit.payload);

        createdPassNo = candidateNo;
        createdRequestPayload = {
          ...reqPayload,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
      });
    } catch (error) {
      if (error instanceof RequestRejectedError) {
        return { success: false, error: error.message };
      }
      handleFirestoreError(
        error,
        OperationType.CREATE,
        `${REQUESTS_COL}/${createdPassNo || 'new'}`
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

        tx.update(reqRef, {
          status: 'PENDING_HOD',
          tgDecision: 'APPROVED',
          tgDecidedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (
          lockSnap.exists() &&
          lockSnap.data()?.activeRequestId === requestId &&
          lockSnap.data()?.status === 'PENDING_TG'
        ) {
          tx.update(lockRef, {
            status: 'PENDING_HOD',
            updatedAt: serverTimestamp(),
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
        tx.update(reqRef, {
          status: 'APPROVED_ACTIVE',
          hodUid,
          hodName: cleanHodName,
          hodDecision: 'APPROVED',
          hodDecidedAt: serverTimestamp(),
          passActivatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (
          lockSnap.exists() &&
          lockSnap.data()?.activeRequestId === requestId &&
          lockSnap.data()?.status === 'PENDING_HOD'
        ) {
          tx.update(lockRef, {
            status: 'APPROVED_ACTIVE',
            passActivatedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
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
    actorName: string
  ): Promise<void> {
    const reqRef = doc(db, REQUESTS_COL, requestId);
    const lockRef = doc(db, LOCKS_COL, studentUid);

    try {
      await runTransaction(db, async (tx) => {
        const [reqSnap, lockSnap] = await Promise.all([tx.get(reqRef), tx.get(lockRef)]);

        if (!reqSnap.exists() || reqSnap.data()?.status !== 'APPROVED_ACTIVE') {
          return;
        }

        const activatedTs = reqSnap.data()?.passActivatedAt;
        if (!activatedTs) {
          return;
        }

        const activatedMs = timestampToMillis(activatedTs);
        if (Date.now() < activatedMs + PASS_VALIDITY_MS + 4000) {
          return;
        }

        tx.update(reqRef, {
          status: 'EXPIRED',
          updatedAt: serverTimestamp(),
        });

        if (
          lockSnap.exists() &&
          lockSnap.data()?.activeRequestId === requestId &&
          lockSnap.data()?.status === 'APPROVED_ACTIVE'
        ) {
          tx.delete(lockRef);
        }

        const cleanExpireActorName =
          (actorName || '').trim().slice(0, 100) || 'Portal User';
        const audit = buildAuditEventDoc({
          requestId,
          actorUid,
          actorRole,
          actorName: cleanExpireActorName,
          action: 'PASS_EXPIRED',
          fromStatus: 'APPROVED_ACTIVE',
          toStatus: 'EXPIRED',
        });
        tx.set(doc(db, AUDIT_COL, audit.id), audit.payload);
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
    }
  },
};
