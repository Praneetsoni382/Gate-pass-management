import {
  collection,
  doc,
  getDocs,
  setDoc,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  onSnapshot,
  serverTimestamp,
  Unsubscribe,
  QueryDocumentSnapshot,
  DocumentData,
} from 'firebase/firestore';
import {
  db,
  auth,
  OperationType,
  handleFirestoreError,
  logFirestoreError,
  timestampToMillis,
} from '../firebase';
import { AuditEvent, UserRole, GatePassStatus } from '../types';

const AUDIT_COLLECTION = 'gatePassAuditEvents';

export function buildAuditEventDoc(event: {
  deterministicId?: string;
  requestId?: string;
  actorUid: string;
  actorRole: UserRole;
  actorName: string;
  action: AuditEvent['action'];
  fromStatus?: GatePassStatus | string;
  toStatus?: GatePassStatus | string;
  metadata?: Record<string, unknown>;
}) {
  const randomPart = crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
  const id = (event.deterministicId || `audit_${Date.now()}_${randomPart}`).slice(0, 120);

  const payload: Record<string, unknown> = {
    id,
    actorUid: event.actorUid,
    actorRole: event.actorRole,
    actorName: (event.actorName || 'User').slice(0, 100),
    action: event.action,
    timestamp: serverTimestamp(),
  };

  if (event.requestId) payload.requestId = event.requestId.slice(0, 128);
  if (event.fromStatus) payload.fromStatus = String(event.fromStatus).slice(0, 40);
  if (event.toStatus) payload.toStatus = String(event.toStatus).slice(0, 40);
  if (event.metadata && Object.keys(event.metadata).length > 0) {
    payload.metadata = event.metadata;
  }

  return { id, payload };
}

function mapAuditDoc(data: DocumentData, id: string): AuditEvent {
  return {
    id: (data.id as string) || id,
    requestId: data.requestId as string | undefined,
    actorUid: data.actorUid as string,
    actorRole: data.actorRole as AuditEvent['actorRole'],
    actorName: data.actorName as string,
    action: data.action as AuditEvent['action'],
    fromStatus: data.fromStatus as AuditEvent['fromStatus'],
    toStatus: data.toStatus as AuditEvent['toStatus'],
    timestamp: timestampToMillis(data.timestamp),
    metadata: data.metadata as Record<string, unknown> | undefined,
  };
}

export const auditService = {
  async logEvent(event: {
    deterministicId?: string;
    requestId?: string;
    actorUid: string;
    actorRole: UserRole;
    actorName: string;
    action: AuditEvent['action'];
    fromStatus?: GatePassStatus | string;
    toStatus?: GatePassStatus | string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    if (!auth.currentUser) return;
    const { id, payload } = buildAuditEventDoc(event);
    try {
      await setDoc(doc(db, AUDIT_COLLECTION, id), payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `${AUDIT_COLLECTION}/${id}`);
    }
  },

  subscribeAuditLogs(
    uid: string,
    role: UserRole,
    callback: (logs: AuditEvent[]) => void
  ): Unsubscribe {
    const colRef = collection(db, AUDIT_COLLECTION);
    const q =
      role === 'HOD'
        ? query(colRef, orderBy('timestamp', 'desc'), limit(100))
        : query(colRef, where('actorUid', '==', uid), orderBy('timestamp', 'desc'), limit(50));

    return onSnapshot(
      q,
      (snapshot) => {
        const events = snapshot.docs.map((d) => mapAuditDoc(d.data(), d.id));
        events.sort((a, b) => b.timestamp - a.timestamp);
        callback(events);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, AUDIT_COLLECTION);
      }
    );
  },

  async fetchAuditLogsPage(params: {
    role: UserRole;
    uid: string;
    pageSize?: number;
    cursor?: QueryDocumentSnapshot<DocumentData> | null;
  }): Promise<{
    logs: AuditEvent[];
    nextCursor: QueryDocumentSnapshot<DocumentData> | null;
    hasMore: boolean;
  }> {
    const pageSize = Math.min(Math.max(params.pageSize || 50, 10), 100);
    const colRef = collection(db, AUDIT_COLLECTION);
    const constraints =
      params.role === 'HOD'
        ? [orderBy('timestamp', 'desc')]
        : [where('actorUid', '==', params.uid), orderBy('timestamp', 'desc')];

    const q = params.cursor
      ? query(colRef, ...constraints, startAfter(params.cursor), limit(pageSize))
      : query(colRef, ...constraints, limit(pageSize));

    try {
      const snap = await getDocs(q);
      const logs = snap.docs.map((d) => mapAuditDoc(d.data(), d.id));
      const nextCursor = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
      return {
        logs,
        nextCursor,
        hasMore: snap.docs.length === pageSize,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, AUDIT_COLLECTION);
    }
  },
};
