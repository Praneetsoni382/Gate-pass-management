import {
  collection,
  doc,
  getDoc,
  query,
  where,
  writeBatch,
  serverTimestamp,
  onSnapshot,
  Unsubscribe,
} from 'firebase/firestore';
import {
  db,
  OperationType,
  handleFirestoreError,
  timestampToMillis,
} from '../firebase';
import { GatePassRequest, UserRole } from '../types';
import { buildAuditEventDoc } from './auditService';
import { pushService } from './pushService';

const REQUESTS_COL = 'gatePassRequests';
const LOCKS_COL = 'studentRequestLocks';
const AUDIT_COL = 'gatePassAuditEvents';
const PASS_VALIDITY_MS = 30 * 60 * 1000;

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

export const passService = {
  subscribeRequests(
    uid: string,
    role: UserRole,
    callback: (requests: GatePassRequest[]) => void
  ): Unsubscribe {
    const colRef = collection(db, REQUESTS_COL);
    const q =
      role === 'HOD'
        ? colRef
        : role === 'TG'
        ? query(colRef, where('tgUid', '==', uid))
        : query(colRef, where('studentUid', '==', uid));

    return onSnapshot(
      q,
      (snapshot) => {
        const list = snapshot.docs.map((d) => mapRequestDoc(d.data(), d.id));
        list.sort((a, b) => b.createdAt - a.createdAt);
        callback(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, REQUESTS_COL);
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
    const lockRef = doc(db, LOCKS_COL, data.studentUid);
    let lockSnap;
    try {
      lockSnap = await getDoc(lockRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `${LOCKS_COL}/${data.studentUid}`);
    }

    if (lockSnap.exists()) {
      const lock = lockSnap.data();
      const lockStatus = lock.status as string;
      const activatedMs = lock.passActivatedAt ? timestampToMillis(lock.passActivatedAt) : 0;

      if (
        lockStatus === 'APPROVED_ACTIVE' &&
        activatedMs > 0 &&
        Date.now() >= activatedMs + PASS_VALIDITY_MS + 4000
      ) {
        // Expire the completed pass and release lock first
        await this.expirePass(
          lock.activeRequestId,
          data.studentUid,
          data.studentUid,
          'STUDENT',
          data.studentName
        );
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

    const year = new Date().getFullYear();
    const randomBytes = new Uint32Array(1);
    crypto.getRandomValues(randomBytes);
    const randomSuffix = 10000 + (randomBytes[0] % 90000);
    const gatePassNo = `GP${year}-${randomSuffix}`;

    const reqRef = doc(db, REQUESTS_COL, gatePassNo);
    const batch = writeBatch(db);

    const reqPayload = {
      id: gatePassNo,
      gatePassNo,
      studentUid: data.studentUid,
      studentName: data.studentName.trim().slice(0, 100),
      studentLoginId: data.studentLoginId.trim().slice(0, 128),
      branch: data.branch.trim().slice(0, 100),
      academicBatch: data.academicBatch.trim().slice(0, 60),
      parentContact: data.parentContact.trim().slice(0, 15),
      photoUrl: data.photoUrl,
      reason: data.reason.trim().slice(0, 250),
      status: 'PENDING_TG' as const,
      tgUid: data.tgUid,
      tgName: data.tgName.trim().slice(0, 100),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    batch.set(reqRef, reqPayload);
    batch.set(lockRef, {
      studentUid: data.studentUid,
      activeRequestId: gatePassNo,
      status: 'PENDING_TG',
      tgUid: data.tgUid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const audit = buildAuditEventDoc({
      requestId: gatePassNo,
      actorUid: data.studentUid,
      actorRole: 'STUDENT',
      actorName: data.studentName,
      action: 'REQUEST_CREATED',
      toStatus: 'PENDING_TG',
      metadata: { reason: reqPayload.reason, assignedTg: reqPayload.tgName },
    });
    batch.set(doc(db, AUDIT_COL, audit.id), audit.payload);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `${REQUESTS_COL}/${gatePassNo}`);
    }

    // Event 1: Notify ONLY the concerned TG asynchronously (never blocks gate pass creation)
    void pushService.dispatchGatePassEventNotification(gatePassNo, 'GATE_PASS_CREATED');

    return {
      success: true,
      request: {
        ...reqPayload,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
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
    const [reqSnap, lockSnap] = await Promise.all([getDoc(reqRef), getDoc(lockRef)]);

    if (!reqSnap.exists() || reqSnap.data()?.status !== 'PENDING_TG') {
      throw new Error('This gate pass request is no longer pending TG review.');
    }

    const batch = writeBatch(db);

    batch.update(reqRef, {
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
      batch.update(lockRef, {
        status: 'PENDING_HOD',
        updatedAt: serverTimestamp(),
      });
    }

    const audit = buildAuditEventDoc({
      requestId,
      actorUid: tgUid,
      actorRole: 'TG',
      actorName: tgName,
      action: 'TG_APPROVED',
      fromStatus: 'PENDING_TG',
      toStatus: 'PENDING_HOD',
      metadata: { studentName },
    });
    batch.set(doc(db, AUDIT_COL, audit.id), audit.payload);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
    }

    // Event 2: Notify ONLY the authorized HOD asynchronously (never notifies Student or other TGs)
    void pushService.dispatchGatePassEventNotification(requestId, 'TG_APPROVED');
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
    const [reqSnap, lockSnap] = await Promise.all([getDoc(reqRef), getDoc(lockRef)]);

    if (!reqSnap.exists() || reqSnap.data()?.status !== 'PENDING_HOD') {
      throw new Error('This gate pass request is no longer awaiting HOD approval.');
    }

    const batch = writeBatch(db);

    batch.update(reqRef, {
      status: 'APPROVED_ACTIVE',
      hodUid,
      hodName: hodName.trim().slice(0, 100),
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
      batch.update(lockRef, {
        status: 'APPROVED_ACTIVE',
        passActivatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const audit = buildAuditEventDoc({
      requestId,
      actorUid: hodUid,
      actorRole: 'HOD',
      actorName: hodName,
      action: 'HOD_APPROVED',
      fromStatus: 'PENDING_HOD',
      toStatus: 'APPROVED_ACTIVE',
      metadata: { studentName, validityMinutes: 30 },
    });
    batch.set(doc(db, AUDIT_COL, audit.id), audit.payload);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
    }

    // Event 3: Notify ONLY the concerned Student asynchronously
    void pushService.dispatchGatePassEventNotification(requestId, 'HOD_APPROVED');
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
    const [reqSnap, lockSnap] = await Promise.all([getDoc(reqRef), getDoc(lockRef)]);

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

    const batch = writeBatch(db);

    batch.update(reqRef, {
      status: 'EXPIRED',
      updatedAt: serverTimestamp(),
    });

    if (
      lockSnap.exists() &&
      lockSnap.data()?.activeRequestId === requestId &&
      lockSnap.data()?.status === 'APPROVED_ACTIVE'
    ) {
      batch.delete(lockRef);
    }

    const audit = buildAuditEventDoc({
      requestId,
      actorUid,
      actorRole,
      actorName,
      action: 'PASS_EXPIRED',
      fromStatus: 'APPROVED_ACTIVE',
      toStatus: 'EXPIRED',
    });
    batch.set(doc(db, AUDIT_COL, audit.id), audit.payload);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
    }
  },
};
