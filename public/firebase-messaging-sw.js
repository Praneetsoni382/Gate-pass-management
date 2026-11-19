/* eslint-disable no-undef */
importScripts('https://www.gstatic.com/firebasejs/11.4.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.4.0/firebase-messaging-compat.js');

/**
 * SISTec Digital Gate Pass — Root Service Worker for Firebase Cloud Messaging
 * Served at /firebase-messaging-sw.js (scope: /)
 * Only public Firebase Web App identification fields are placed here (no secrets/admin keys).
 */
const PUBLIC_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyBATFyZ9ZCU38YSMO-zpUSrL_XdlskqLLg',
  authDomain: 'ai-studio-project-gatepass.firebaseapp.com',
  projectId: 'ai-studio-project-gatepass',
  storageBucket: 'ai-studio-project-gatepass.firebasestorage.app',
  messagingSenderId: '443360314362',
  appId: '1:443360314362:web:667eb3a7b628621d985a43',
};

if (!firebase.apps.length) {
  firebase.initializeApp(PUBLIC_FIREBASE_CONFIG);
}

const messaging = firebase.messaging();

function sanitizeInternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '/';
  var trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 256) return '/';
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return '/';
  }
  var lower = trimmed.toLowerCase();
  if (lower.includes('javascript:') || lower.includes('data:') || lower.includes('vbscript:')) {
    return '/';
  }
  if (!/^\/[a-zA-Z0-9_/?=&.%-]*$/.test(trimmed)) {
    return '/';
  }
  return trimmed;
}

messaging.onBackgroundMessage(function (payload) {
  var data = (payload && payload.data) || {};
  var notif = (payload && payload.notification) || {};

  var title = String(data.title || notif.title || 'SISTec Digital Gate Pass');
  var body = String(data.body || notif.body || 'You have a gate pass update.');
  var tag = String(data.dedupeKey || data.notificationId || 'sistec-gatepass-update');
  var safeUrl = sanitizeInternalUrl(data.safeInternalUrl || '/');

  return self.registration.showNotification(title, {
    body: body,
    icon: '/assets/sistec-logo.png',
    badge: '/assets/sistec-logo.png',
    tag: tag,
    renotify: false,
    requireInteraction: data.eventType === 'GATE_PASS_CREATED' || data.eventType === 'TG_APPROVED',
    data: {
      safeInternalUrl: safeUrl,
      eventType: data.eventType || '',
      requestId: data.requestId || '',
      notificationId: data.notificationId || '',
      recipientRole: data.recipientRole || '',
    },
  });
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var notifData = (event.notification && event.notification.data) || {};
  var safePath = sanitizeInternalUrl(notifData.safeInternalUrl || '/');
  var targetFullUrl = self.location.origin + safePath;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then(function (clientList) {
        for (var i = 0; i < clientList.length; i++) {
          var client = clientList[i];
          if (client.url && client.url.indexOf(self.location.origin) === 0) {
            if (typeof client.postMessage === 'function') {
              client.postMessage({
                type: 'GATEPASS_NOTIFICATION_CLICK',
                url: safePath,
                eventType: notifData.eventType || '',
                requestId: notifData.requestId || '',
                notificationId: notifData.notificationId || '',
              });
            }
            if (typeof client.focus === 'function') {
              return client.focus();
            }
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow(targetFullUrl);
        }
        return undefined;
      })
  );
});
