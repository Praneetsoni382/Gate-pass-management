import {
  collection,
  doc,
  setDoc,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  Unsubscribe,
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
  const id = `audit_${Date.now()}_${randomPart}`.slice(0, 120);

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

export const auditService = {
  async logEvent(event: {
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
        ? query(colRef, orderBy('timestamp', 'desc'), limit(200))
        : query(colRef, where('actorUid', '==', uid), orderBy('timestamp', 'desc'), limit(100));

    return onSnapshot(
      q,
      (snapshot) => {
        const events: AuditEvent[] = snapshot.docs.map((d) => {
          const data = d.data();
          return {
            id: data.id || d.id,
            requestId: data.requestId,
            actorUid: data.actorUid,
            actorRole: data.actorRole,
            actorName: data.actorName,
            action: data.action,
            fromStatus: data.fromStatus,
            toStatus: data.toStatus,
            timestamp: timestampToMillis(data.timestamp),
            metadata: data.metadata,
          };
        });
        events.sort((a, b) => b.timestamp - a.timestamp);
        callback(events);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, AUDIT_COLLECTION);
      }
    );
  },
};
