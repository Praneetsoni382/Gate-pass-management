import { getMessaging, getToken, isSupported, onMessage, Unsubscribe } from 'firebase/messaging';
import { app, auth } from '../firebase';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  ForegroundToastItem,
  NotificationDevice,
  NotificationPreferences,
  PushEventType,
} from '../types';

const IDB_NAME = 'sistec_gatepass_push_db';
const IDB_STORE = 'kv';
const DEVICE_ID_KEY = 'sistec_browser_device_id';
const PUSH_REG_CACHE_PREFIX = 'push_reg_cache_';
const PUSH_REG_TTL_MS = 24 * 60 * 60 * 1000;
const memoryKvFallback = new Map<string, string>();
let inFlightDeviceIdPromise: Promise<string> | null = null;

interface CachedPushRegistration {
  uid: string;
  deviceId: string;
  fcmToken: string;
  permissionState: NotificationPermission;
  registeredAt: number;
}

function openPushIdb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet(key: string): Promise<string | null> {
  const db = await openPushIdb();
  if (!db) return memoryKvFallback.get(key) ?? null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => resolve(memoryKvFallback.get(key) ?? null);
    } catch {
      resolve(memoryKvFallback.get(key) ?? null);
    }
  });
}

async function idbSet(key: string, value: string): Promise<void> {
  memoryKvFallback.set(key, value);
  const db = await openPushIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function generateRandomDeviceId(): string {
  const bytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `dev_${hex}`;
}

export async function getOrCreateBrowserDeviceId(): Promise<string> {
  if (inFlightDeviceIdPromise) return inFlightDeviceIdPromise;
  inFlightDeviceIdPromise = (async () => {
    const existing = await idbGet(DEVICE_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{4,96}$/.test(existing)) {
      return existing;
    }
    const created = generateRandomDeviceId();
    await idbSet(DEVICE_ID_KEY, created);
    return created;
  })();
  try {
    return await inFlightDeviceIdPromise;
  } finally {
    inFlightDeviceIdPromise = null;
  }
}

export async function isNotificationBannerDismissed(uid: string): Promise<boolean> {
  const val = await idbGet(`banner_dismissed_${uid}`);
  return val === '1';
}

export async function setNotificationBannerDismissed(uid: string): Promise<void> {
  await idbSet(`banner_dismissed_${uid}`, '1');
}

export function detectBrowserMetadata(): {
  platform: string;
  browserName: string;
  userAgent: string;
} {
  if (typeof navigator === 'undefined') {
    return { platform: 'web', browserName: 'Browser', userAgent: 'Unknown' };
  }
  const ua = navigator.userAgent || 'Unknown';
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
    navigator.platform ||
    'web';

  let browserName = 'Browser';
  if (ua.includes('Edg/')) browserName = 'Microsoft Edge';
  else if (ua.includes('Chrome/') && !ua.includes('Edg/')) browserName = 'Google Chrome';
  else if (ua.includes('Firefox/')) browserName = 'Mozilla Firefox';
  else if (ua.includes('Safari/') && !ua.includes('Chrome/')) browserName = 'Apple Safari';

  return {
    platform: String(platform).slice(0, 64),
    browserName,
    userAgent: ua.slice(0, 512),
  };
}

export function isValidSafeInternalPath(url: string): boolean {
  if (typeof url !== 'string') return false;
  if (url.length < 1 || url.length > 256) return false;
  if (!url.startsWith('/') || url.startsWith('//') || url.startsWith('/\\')) return false;
  const lower = url.toLowerCase();
  if (lower.includes('javascript:') || lower.includes('data:') || lower.includes('vbscript:')) {
    return false;
  }
  return /^\/[a-zA-Z0-9_/?=&.%-]*$/.test(url);
}

export function getBrowserPermissionState(): NotificationPermission | 'unsupported' {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    !('serviceWorker' in navigator)
  ) {
    return 'unsupported';
  }
  return Notification.permission;
}

export async function isBrowserPushSupported(): Promise<boolean> {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return false;
  }
  try {
    return await isSupported();
  } catch {
    return false;
  }
}

export interface PushPublicConfig {
  vapidKey: string;
  vapidKeyConfigured: boolean;
  diagnostic?: string;
}

let cachedPushConfig: PushPublicConfig | null = null;

export async function getPushPublicConfig(): Promise<PushPublicConfig> {
  if (cachedPushConfig?.vapidKeyConfigured) return cachedPushConfig;

  const clientEnvVapid = String(
    import.meta.env.VITE_FIREBASE_VAPID_KEY ||
      (firebaseConfig as { vapidKey?: string }).vapidKey ||
      ''
  ).trim();

  try {
    const resp = await fetch('/api/push/config');
    if (resp.ok) {
      const data = (await resp.json()) as {
        vapidKey?: string;
        vapidKeyConfigured?: boolean;
        diagnostic?: string;
      };
      const mergedVapid = (data.vapidKey || clientEnvVapid || '').trim();
      cachedPushConfig = {
        vapidKey: mergedVapid,
        vapidKeyConfigured: Boolean(mergedVapid),
        diagnostic: !mergedVapid && data.diagnostic ? String(data.diagnostic) : undefined,
      };
      return cachedPushConfig;
    }
  } catch {
    // Fallback cleanly to Vite env config
  }

  cachedPushConfig = {
    vapidKey: clientEnvVapid,
    vapidKeyConfigured: Boolean(clientEnvVapid),
    diagnostic: !clientEnvVapid
      ? 'Public Web Push VAPID key is not configured (set VITE_FIREBASE_VAPID_KEY or FIREBASE_WEB_VAPID_KEY).'
      : undefined,
  };
  return cachedPushConfig;
}

async function getActiveAuthHeader(): Promise<Record<string, string> | null> {
  const fbUser = auth.currentUser;
  if (!fbUser) return null;
  try {
    const token = await fbUser.getIdToken();
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };
  } catch {
    return null;
  }
}

export interface PushSyncResult {
  ok: boolean;
  status:
    | 'REGISTERED'
    | 'PERMISSION_DEFAULT'
    | 'PERMISSION_DENIED'
    | 'UNSUPPORTED'
    | 'MISSING_VAPID_KEY'
    | 'SW_ERROR'
    | 'BACKEND_UNAVAILABLE';
  message?: string;
  deviceId?: string;
}

export const pushService = {
  async registerServiceWorker(): Promise<ServiceWorkerRegistration> {
    const reg = await navigator.serviceWorker.register('/firebase-messaging-sw.js', {
      scope: '/',
    });
    await navigator.serviceWorker.ready;
    return reg;
  },

  async syncDevicePushToken(options?: { requestPermission?: boolean }): Promise<PushSyncResult> {
    const supported = await isBrowserPushSupported();
    if (!supported) {
      return {
        ok: false,
        status: 'UNSUPPORTED',
        message: 'Browser push notifications are not supported in this browser or context.',
      };
    }

    let permission: NotificationPermission = Notification.permission;
    if (options?.requestPermission && permission === 'default') {
      permission = await Notification.requestPermission();
    }

    if (permission === 'denied') {
      return {
        ok: false,
        status: 'PERMISSION_DENIED',
        message:
          'Notifications are blocked in your browser settings. Enable them from the browser address bar site settings.',
      };
    }

    if (permission !== 'granted') {
      return {
        ok: false,
        status: 'PERMISSION_DEFAULT',
        message: 'Notification permission has not been granted yet.',
      };
    }

    const config = await getPushPublicConfig();
    const cleanVapidKey = (config.vapidKey || '').trim().replace(/^["']+|["']+$/g, '');
    if (!config.vapidKeyConfigured || !cleanVapidKey) {
      return {
        ok: false,
        status: 'MISSING_VAPID_KEY',
        message:
          config.diagnostic ||
          'Web Push VAPID key is not configured yet. Real-time in-app alerts remain active while the dashboard is open.',
      };
    }

    if (!/^B[A-Za-z0-9_-]{80,96}$/.test(cleanVapidKey)) {
      return {
        ok: false,
        status: 'MISSING_VAPID_KEY',
        message:
          'Public Web Push VAPID key format is invalid (expected ~87-char Base64URL key starting with "B").',
      };
    }

    let swRegistration: ServiceWorkerRegistration;
    try {
      swRegistration = await this.registerServiceWorker();
    } catch (err) {
      return {
        ok: false,
        status: 'SW_ERROR',
        message:
          err instanceof Error ? err.message : 'Could not register push service worker.',
      };
    }

    try {
      const messaging = getMessaging(app);
      let fcmToken: string;
      try {
        fcmToken = await getToken(messaging, {
          vapidKey: cleanVapidKey,
          serviceWorkerRegistration: swRegistration,
        });
      } catch (firstErr) {
        const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        // Auto-recover if a stale/mismatched PushSubscription exists in the service worker
        if (
          /push service error|AbortError|InvalidStateError|applicationServerKey/i.test(firstMsg)
        ) {
          try {
            const existingSub = await swRegistration.pushManager.getSubscription();
            if (existingSub) {
              await existingSub.unsubscribe();
            }
          } catch {
            // Ignore cleanup failure and still attempt one fresh getToken
          }
          fcmToken = await getToken(messaging, {
            vapidKey: cleanVapidKey,
            serviceWorkerRegistration: swRegistration,
          });
        } else {
          throw firstErr;
        }
      }

      if (!fcmToken) {
        return {
          ok: false,
          status: 'SW_ERROR',
          message: 'Browser push registration did not complete on this device. In-app notifications remain active.',
        };
      }

      const uid = auth.currentUser?.uid || '';
      const deviceId = await getOrCreateBrowserDeviceId();

      if (uid) {
        try {
          const cachedRaw = await idbGet(`${PUSH_REG_CACHE_PREFIX}${uid}`);
          if (cachedRaw) {
            const cached = JSON.parse(cachedRaw) as Partial<CachedPushRegistration>;
            if (
              cached.uid === uid &&
              cached.deviceId === deviceId &&
              cached.fcmToken === fcmToken &&
              cached.permissionState === 'granted' &&
              permission === 'granted' &&
              typeof cached.registeredAt === 'number' &&
              Date.now() - cached.registeredAt < PUSH_REG_TTL_MS
            ) {
              return {
                ok: true,
                status: 'REGISTERED',
                deviceId,
              };
            }
          }
        } catch {
          // Ignore malformed cache and re-register cleanly
        }
      }

      const headers = await getActiveAuthHeader();
      if (!headers) {
        return {
          ok: false,
          status: 'BACKEND_UNAVAILABLE',
          message: 'No authenticated session available for token registration.',
        };
      }

      const meta = detectBrowserMetadata();
      const resp = await fetch('/api/push/register', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          deviceId,
          fcmToken,
          platform: meta.platform,
          browserName: meta.browserName,
          userAgent: meta.userAgent,
          permissionState: permission,
        }),
      });

      if (!resp.ok) {
        if (uid) {
          await idbSet(`${PUSH_REG_CACHE_PREFIX}${uid}`, '').catch(() => {});
        }
        const rawText = await resp.text().catch(() => '');
        let parsedError = '';
        try {
          const data = JSON.parse(rawText) as { error?: string; code?: string };
          parsedError = data.error ? String(data.error) : '';
        } catch {
          // Non-JSON response (e.g. proxy/gateway HTML error page)
        }
        const detail =
          parsedError ||
          (rawText && !rawText.trim().startsWith('<') ? rawText.trim().slice(0, 180) : '') ||
          `Server returned HTTP ${resp.status} while registering push device.`;
        return {
          ok: false,
          status: 'BACKEND_UNAVAILABLE',
          message: detail,
        };
      }

      if (uid) {
        const cacheEntry: CachedPushRegistration = {
          uid,
          deviceId,
          fcmToken,
          permissionState: permission,
          registeredAt: Date.now(),
        };
        await idbSet(`${PUSH_REG_CACHE_PREFIX}${uid}`, JSON.stringify(cacheEntry)).catch(() => {});
      }

      return {
        ok: true,
        status: 'REGISTERED',
        deviceId,
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Failed to initialize browser push token.';
      if (/push service error/i.test(rawMsg)) {
        return {
          ok: false,
          status: 'SW_ERROR',
          message:
            'This browser could not subscribe to push notifications right now (try opening in a standard non-private browser window or checking browser notification settings). In-app notifications remain active.',
        };
      }
      return {
        ok: false,
        status: 'SW_ERROR',
        message: rawMsg,
      };
    }
  },

  async unregisterCurrentDeviceOnLogout(): Promise<void> {
    try {
      const uid = auth.currentUser?.uid || '';
      if (uid) {
        await idbSet(`${PUSH_REG_CACHE_PREFIX}${uid}`, '').catch(() => {});
      }
      const headers = await getActiveAuthHeader();
      if (!headers) return;
      const deviceId = await getOrCreateBrowserDeviceId();
      await fetch(`/api/push/devices/${encodeURIComponent(deviceId)}`, {
        method: 'DELETE',
        headers,
        keepalive: true,
      });
    } catch {
      // Logout must always succeed cleanly even when server or network is offline
    }
  },

  async dispatchGatePassEventNotification(
    requestId: string,
    eventType: PushEventType
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const headers = await getActiveAuthHeader();
      if (!headers) {
        return { ok: false, error: 'Missing active auth token.' };
      }

      const resp = await fetch('/api/push/dispatch-event', {
        method: 'POST',
        headers,
        body: JSON.stringify({ requestId, eventType }),
        keepalive: true,
      });

      if (!resp.ok) {
        const data = await resp.json().catch(() => ({}));
        return { ok: false, error: String(data.error || `HTTP ${resp.status}`) };
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Notification dispatch request failed.',
      };
    }
  },

  async subscribeForegroundMessages(
    onToast: (toast: ForegroundToastItem) => void
  ): Promise<Unsubscribe> {
    const supported = await isBrowserPushSupported();
    if (!supported) return () => {};

    try {
      const messaging = getMessaging(app);
      return onMessage(messaging, (payload) => {
        const data = (payload.data || {}) as Record<string, string>;
        const notif = payload.notification;
        const title = data.title || notif?.title || 'SISTec Digital Gate Pass';
        const body = data.body || notif?.body || 'You have a new gate pass update.';
        const rawUrl = data.safeInternalUrl || '/';
        const safeInternalUrl = isValidSafeInternalPath(rawUrl) ? rawUrl : '/';

        onToast({
          id: data.dedupeKey || data.notificationId || `fg_${Date.now()}`,
          title,
          body,
          safeInternalUrl,
          eventType: data.eventType as PushEventType | undefined,
          requestId: data.requestId,
          notificationId: data.notificationId,
          receivedAt: Date.now(),
        });
      });
    } catch {
      return () => {};
    }
  },

  async getMyDevices(): Promise<NotificationDevice[]> {
    const headers = await getActiveAuthHeader();
    if (!headers) return [];
    try {
      const resp = await fetch('/api/push/devices', { headers });
      if (!resp.ok) return [];
      const data = (await resp.json()) as { devices?: NotificationDevice[] };
      return Array.isArray(data.devices) ? data.devices : [];
    } catch {
      return [];
    }
  },

  async removeDevice(deviceId: string): Promise<boolean> {
    const headers = await getActiveAuthHeader();
    if (!headers) return false;
    try {
      const resp = await fetch(`/api/push/devices/${encodeURIComponent(deviceId)}`, {
        method: 'DELETE',
        headers,
      });
      return resp.ok;
    } catch {
      return false;
    }
  },

  async getMyPreferences(): Promise<NotificationPreferences | null> {
    const headers = await getActiveAuthHeader();
    if (!headers) return null;
    try {
      const resp = await fetch('/api/push/preferences', { headers });
      if (!resp.ok) return null;
      const data = (await resp.json()) as { preferences?: NotificationPreferences };
      return data.preferences || null;
    } catch {
      return null;
    }
  },

  async updateMyPreferences(prefs: {
    inAppEnabled?: boolean;
    pushEnabled?: boolean;
  }): Promise<NotificationPreferences | null> {
    const headers = await getActiveAuthHeader();
    if (!headers) return null;
    try {
      const resp = await fetch('/api/push/preferences', {
        method: 'PATCH',
        headers,
        body: JSON.stringify(prefs),
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as { preferences?: NotificationPreferences };
      return data.preferences || null;
    } catch {
      return null;
    }
  },

  async sendSelfTestPush(): Promise<{
    ok: boolean;
    sentCount: number;
    failureCount: number;
    status?: string;
    message?: string;
  }> {
    const headers = await getActiveAuthHeader();
    if (!headers) {
      return { ok: false, sentCount: 0, failureCount: 0, message: 'Sign in required.' };
    }
    try {
      const resp = await fetch('/api/push/test', {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return {
          ok: false,
          sentCount: 0,
          failureCount: 0,
          message: String(
            data.message || data.error || `Could not send test notification (HTTP ${resp.status}).`
          ),
        };
      }
      return {
        ok: true,
        sentCount: Number(data.sentCount || 0),
        failureCount: Number(data.failureCount || 0),
        status: String(data.status || 'SENT'),
        message: data.message ? String(data.message) : undefined,
      };
    } catch (err) {
      return {
        ok: false,
        sentCount: 0,
        failureCount: 0,
        message: err instanceof Error ? err.message : 'Network error sending test notification.',
      };
    }
  },
};
