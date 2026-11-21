import {
  collection,
  doc,
  onSnapshot,
  query,
  orderBy,
  limit,
  serverTimestamp,
  Unsubscribe,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  db,
  OperationType,
  handleFirestoreError,
  timestampToMillis,
} from '../firebase';
import { AppNotification } from '../types';

const NOTIFICATIONS_COL = 'notifications';

function mapNotificationDoc(
  data: Record<string, unknown>,
  id: string
): AppNotification {
  return {
    id: (data.id as string) || id,
    recipientUserId: String(data.recipientUserId || ''),
    recipientRole: (data.recipientRole as AppNotification['recipientRole']) || 'STUDENT',
    actorUserId: String(data.actorUserId || ''),
    actorRole: (data.actorRole as AppNotification['actorRole']) || 'STUDENT',
    actorName: String(data.actorName || ''),
    eventType: (data.eventType as AppNotification['eventType']) || 'GATE_PASS_CREATED',
    requestId: String(data.requestId || ''),
    gatePassNo: String(data.gatePassNo || ''),
    title: String(data.title || 'Gate Pass Notification'),
    body: String(data.body || ''),
    safeInternalUrl: String(data.safeInternalUrl || '/'),
    read: Boolean(data.read),
    readAt: data.readAt ? timestampToMillis(data.readAt) : undefined,
    fcmStatus: (data.fcmStatus as AppNotification['fcmStatus']) || 'PENDING',
    fcmSentCount: Number(data.fcmSentCount || 0),
    fcmFailureCount: Number(data.fcmFailureCount || 0),
    fcmErrorSummary:
      typeof data.fcmErrorSummary === 'string' ? data.fcmErrorSummary : undefined,
    dedupeKey: String(data.dedupeKey || ''),
    createdAt: timestampToMillis(data.createdAt),
    updatedAt: timestampToMillis(data.updatedAt),
  };
}

export const notificationService = {
  subscribeMyNotifications(
    uid: string,
    callback: (items: AppNotification[]) => void
  ): Unsubscribe {
    const q = query(
      collection(db, NOTIFICATIONS_COL),
      where('recipientUserId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(50)
    );

    return onSnapshot(
      q,
      (snapshot) => {
        const list = snapshot.docs.map((d) => mapNotificationDoc(d.data(), d.id));
        list.sort((a, b) => b.createdAt - a.createdAt);
        callback(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, NOTIFICATIONS_COL);
      }
    );
  },

  async markAsRead(notificationId: string): Promise<void> {
    if (!notificationId) return;
    try {
      await updateDoc(doc(db, NOTIFICATIONS_COL, notificationId), {
        read: true,
        readAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-blocking: UI remains responsive if already read or purged
    }
  },

  async markAllAsRead(notifications: AppNotification[]): Promise<void> {
    const unread = notifications.filter((n) => !n.read);
    if (unread.length === 0) return;

    const batch = writeBatch(db);
    unread.slice(0, 200).forEach((item) => {
      batch.update(doc(db, NOTIFICATIONS_COL, item.id), {
        read: true,
        readAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    try {
      await batch.commit();
    } catch {
      // Non-blocking cleanup
    }
  },
};
