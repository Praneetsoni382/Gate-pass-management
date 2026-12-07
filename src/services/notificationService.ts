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
  logFirestoreError,
  timestampToMillis,
} from '../firebase';
import { AppNotification } from '../types';
import {
  CACHE_TTL_PRESETS,
  firestoreCacheService,
  listenerManager,
  quotaDiagnosticsService,
} from './cache';

const NOTIFICATIONS_COL = 'notifications';
const recentlyMarkedReadIds = new Set<string>();

function rememberMarkedRead(id: string): void {
  if (!id) return;
  recentlyMarkedReadIds.add(id);
  if (recentlyMarkedReadIds.size > 200) {
    const oldest = recentlyMarkedReadIds.values().next().value;
    if (oldest !== undefined) recentlyMarkedReadIds.delete(oldest);
  }
}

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
    const streamKey = `notifications:${uid}`;
    const cacheKey = `notifications:${uid}:recent`;
    let hasLive = false;

    void firestoreCacheService
      .readWarmOnly<AppNotification[]>('profiles', cacheKey)
      .then((warm) => {
        if (!hasLive && Array.isArray(warm) && warm.length > 0) {
          callback(warm);
        }
      })
      .catch(() => {});

    return listenerManager.subscribe<AppNotification[]>(
      streamKey,
      (emit, emitError) => {
        const q = query(
          collection(db, NOTIFICATIONS_COL),
          where('recipientUserId', '==', uid),
          orderBy('createdAt', 'desc'),
          limit(20)
        );

        const unsubSnap = onSnapshot(
          q,
          (snapshot) => {
            const list = snapshot.docs.map((d) => mapNotificationDoc(d.data(), d.id));
            list.sort((a, b) => b.createdAt - a.createdAt);
            hasLive = true;
            const fromCache = Boolean(snapshot.metadata?.fromCache);
            const signature = `${list.length}:${list
              .map((n) => `${n.id}@${n.updatedAt || 0}@${n.read ? 1 : 0}`)
              .join('|')}`;
            firestoreCacheService.scheduleWarmCache({
              key: cacheKey,
              namespace: 'notifications',
              store: 'profiles',
              uidScope: uid,
              ttlMs: CACHE_TTL_PRESETS.profile.ttlMs,
              swrMs: CACHE_TTL_PRESETS.profile.swrMs,
              value: list,
              signature,
              fromCache,
            });
            emit(list, {
              fromCache,
              hasPendingWrites: Boolean(snapshot.metadata?.hasPendingWrites),
            });
          },
          (error) => {
            logFirestoreError(error, OperationType.LIST, NOTIFICATIONS_COL);
            emitError(error);
          }
        );

        return () => {
          firestoreCacheService.cancelScheduledWarmCache(cacheKey);
          unsubSnap();
        };
      },
      (items) => {
        hasLive = true;
        callback(items);
      }
    );
  },

  async markAsRead(notificationId: string, alreadyRead = false): Promise<void> {
    if (!notificationId) return;
    if (alreadyRead || recentlyMarkedReadIds.has(notificationId)) {
      quotaDiagnosticsService.recordWriteSkipped(`notification:read:${notificationId}`);
      return;
    }
    rememberMarkedRead(notificationId);
    try {
      quotaDiagnosticsService.recordWriteInitiated('notification:markAsRead', 1);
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
    const unread = notifications.filter((n) => !n.read && !recentlyMarkedReadIds.has(n.id));
    if (unread.length === 0) {
      quotaDiagnosticsService.recordWriteSkipped('notification:markAllAsRead');
      return;
    }

    const batch = writeBatch(db);
    const slice = unread.slice(0, 200);
    slice.forEach((item) => {
      rememberMarkedRead(item.id);
      batch.update(doc(db, NOTIFICATIONS_COL, item.id), {
        read: true,
        readAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    try {
      quotaDiagnosticsService.recordWriteInitiated('notification:markAllAsRead', slice.length);
      await batch.commit();
    } catch {
      // Non-blocking cleanup
    }
  },
};
