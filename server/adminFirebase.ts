import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeApp, getApps, cert, applicationDefault } from 'firebase-admin/app';
import type { App as AdminApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { Auth as AdminAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import type { Firestore as AdminFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import type { Messaging as AdminMessaging } from 'firebase-admin/messaging';

export const FIXED_HOD_EMAIL = 'praneetsoni20480@gmail.com';

export interface FirebaseAppletConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId: string;
  storageBucket?: string;
  messagingSenderId: string;
  measurementId?: string;
  recaptchaSiteKey?: string;
  vapidKey?: string;
}

/**
 * Public (non-secret) Firebase Web App fallback configuration matching firebase-applet-config.json.
 * Guarantees loadAppletConfig() never crashes serverless routes if the JSON file is not
 * present at process.cwd() in a bundled serverless runtime.
 */
const FALLBACK_PUBLIC_APPLET_CONFIG: FirebaseAppletConfig = {
  projectId: 'ai-studio-project-gatepass',
  appId: '1:443360314362:web:667eb3a7b628621d985a43',
  apiKey: 'AIzaSyBATFyZ9ZCU38YSMO-zpUSrL_XdlskqLLg',
  authDomain: 'ai-studio-project-gatepass.firebaseapp.com',
  firestoreDatabaseId: 'ai-studio-gatepassmanageme-7a072f0f-ab23-4b32-8495-2f0917393bf8',
  storageBucket: 'ai-studio-project-gatepass.firebasestorage.app',
  messagingSenderId: '443360314362',
};

let cachedAppletConfig: FirebaseAppletConfig | null = null;
let cachedAdminApp: AdminApp | null = null;

export function loadAppletConfig(): FirebaseAppletConfig {
  if (cachedAppletConfig) return cachedAppletConfig;

  try {
    const cwdCandidate = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cwdCandidate)) {
      cachedAppletConfig = JSON.parse(fs.readFileSync(cwdCandidate, 'utf8')) as FirebaseAppletConfig;
      return cachedAppletConfig;
    }
  } catch {
    // Fall through to relative/embedded resolution
  }

  try {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const relCandidate = path.resolve(currentDir, '../firebase-applet-config.json');
    if (fs.existsSync(relCandidate)) {
      cachedAppletConfig = JSON.parse(fs.readFileSync(relCandidate, 'utf8')) as FirebaseAppletConfig;
      return cachedAppletConfig;
    }
    const req = createRequire(import.meta.url);
    cachedAppletConfig = req('../firebase-applet-config.json') as FirebaseAppletConfig;
    return cachedAppletConfig;
  } catch {
    cachedAppletConfig = { ...FALLBACK_PUBLIC_APPLET_CONFIG };
    return cachedAppletConfig;
  }
}

export type AdminResolution =
  | {
      ok: true;
      adminApp: AdminApp;
      adminAuth: AdminAuth;
      db: AdminFirestore;
      messaging: AdminMessaging;
      appletConfig: FirebaseAppletConfig;
    }
  | {
      ok: false;
      code: string;
      message: string;
      missingConfig: string[];
    };

function normalizePrivateKey(raw: string): string {
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1);
  }
  return cleaned.replace(/\\n/g, '\n');
}

function parseServiceAccountJson(raw: string): Record<string, unknown> {
  let trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && !trimmed.startsWith('{"'))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }

  let parsed: Record<string, unknown>;
  if (trimmed.startsWith('{')) {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } else {
    const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim();
    if (!decoded.startsWith('{')) {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON must be valid JSON or base64-encoded JSON.');
    }
    parsed = JSON.parse(decoded) as Record<string, unknown>;
  }

  if (typeof parsed.private_key === 'string') {
    parsed.private_key = normalizePrivateKey(parsed.private_key);
  }
  return parsed;
}

export function getAdminServices(): AdminResolution {
  const appletConfig = loadAppletConfig();
  const serviceAccountRaw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  const splitClientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const splitPrivateKeyRaw = (process.env.FIREBASE_PRIVATE_KEY || '').trim();
  const splitProjectId = (process.env.FIREBASE_PROJECT_ID || appletConfig.projectId).trim();
  const credsPath = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();

  const hasSplitCredentials = Boolean(splitClientEmail && splitPrivateKeyRaw);

  if (!serviceAccountRaw && !hasSplitCredentials && !credsPath) {
    return {
      ok: false,
      code: 'MISSING_ADMIN_CREDENTIALS',
      message:
        'Firebase Admin SDK credentials are not configured on the server. Set FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY) for project ai-studio-project-gatepass.',
      missingConfig: [
        'FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY)',
      ],
    };
  }

  try {
    if (!cachedAdminApp) {
      const apps = getApps();
      const existingNamed = apps.find((a) => a.name === 'gatepass-backend');
      const existingDefault = apps.find((a) => a.name === '[DEFAULT]');

      if (existingNamed) {
        cachedAdminApp = existingNamed;
      } else if (existingDefault) {
        cachedAdminApp = existingDefault;
      } else if (serviceAccountRaw) {
        const parsedSa = parseServiceAccountJson(serviceAccountRaw);
        cachedAdminApp = initializeApp(
          {
            credential: cert(parsedSa),
            projectId:
              (typeof parsedSa.project_id === 'string' && parsedSa.project_id.trim()) ||
              appletConfig.projectId,
          },
          'gatepass-backend'
        );
      } else if (hasSplitCredentials) {
        cachedAdminApp = initializeApp(
          {
            credential: cert({
              projectId: splitProjectId,
              clientEmail: splitClientEmail,
              privateKey: normalizePrivateKey(splitPrivateKeyRaw),
            }),
            projectId: splitProjectId,
          },
          'gatepass-backend'
        );
      } else {
        const resolvedPath = path.resolve(process.cwd(), credsPath);
        if (fs.existsSync(resolvedPath)) {
          const parsedFile = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
          if (typeof parsedFile.private_key === 'string') {
            parsedFile.private_key = normalizePrivateKey(parsedFile.private_key);
          }
          cachedAdminApp = initializeApp(
            {
              credential: cert(parsedFile),
              projectId: appletConfig.projectId,
            },
            'gatepass-backend'
          );
        } else {
          cachedAdminApp = initializeApp(
            {
              credential: applicationDefault(),
              projectId: appletConfig.projectId,
            },
            'gatepass-backend'
          );
        }
      }
    }

    const adminAuth = getAuth(cachedAdminApp);
    const dbId = (appletConfig.firestoreDatabaseId || '').trim();
    const db =
      dbId && dbId !== '(default)'
        ? getFirestore(cachedAdminApp, dbId)
        : getFirestore(cachedAdminApp);
    const messaging = getMessaging(cachedAdminApp);
    return { ok: true, adminApp: cachedAdminApp, adminAuth, db, messaging, appletConfig };
  } catch (err) {
    const safeReason =
      err instanceof Error
        ? err.message.replace(/-----BEGIN[\s\S]*?-----END[^-]+-----/g, '[REDACTED_KEY]').slice(0, 220)
        : 'Unknown initialization error';
    console.error(
      '[AdminFirebase]',
      JSON.stringify({
        code: 'ADMIN_INIT_FAILED',
        projectId: appletConfig.projectId,
        credentialSource: serviceAccountRaw
          ? 'FIREBASE_SERVICE_ACCOUNT_JSON'
          : hasSplitCredentials
          ? 'FIREBASE_CLIENT_EMAIL+FIREBASE_PRIVATE_KEY'
          : 'GOOGLE_APPLICATION_CREDENTIALS',
        reason: safeReason,
      })
    );
    return {
      ok: false,
      code: 'ADMIN_INIT_FAILED',
      message: 'Failed to initialize Firebase Admin SDK. Verify server credentials configuration.',
      missingConfig: [
        'Valid FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY',
      ],
    };
  }
}

export type SharedRateLimitScope =
  | 'FORGOT_PASSWORD'
  | 'FORGOT_PASSWORD_IP'
  | 'PROFILE_VERIFY'
  | 'PROFILE_VERIFY_IP'
  | 'CONFIRM_RESET'
  | 'CONFIRM_LINK_RESET'
  | 'PURGE_USER'
  | 'BATCH_PURGE'
  | 'TG_BULK_PURGE'
  | 'PROVISION_CHUNK'
  | 'PUSH_REGISTER'
  | 'PUSH_TEST'
  | 'PUSH_DISPATCH';

export const DEFAULT_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export async function enforceSharedRateLimit(
  db: AdminFirestore,
  limitId: string,
  scope: SharedRateLimitScope,
  maxCount: number,
  windowMs = DEFAULT_RATE_LIMIT_WINDOW_MS
): Promise<boolean> {
  const { FieldValue } = await import('firebase-admin/firestore');
  const safeId = limitId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const ref = db.collection('recoveryRateLimits').doc(safeId);
  const now = Date.now();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.set(ref, {
        id: safeId,
        scope,
        count: 1,
        windowStartedAt: now,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return true;
    }

    const data = snap.data()!;
    const windowStartedAt = Number(data.windowStartedAt || 0);
    const count = Number(data.count || 0);

    if (now - windowStartedAt >= windowMs) {
      tx.set(ref, {
        id: safeId,
        scope,
        count: 1,
        windowStartedAt: now,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return true;
    }

    if (count >= maxCount) {
      return false;
    }

    tx.update(ref, {
      count: count + 1,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  });
}
