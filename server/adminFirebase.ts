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
  const hasRuntimeAdc = Boolean(
    process.env.K_SERVICE ||
      process.env.GOOGLE_RUNTIME ||
      process.env.CNB_STACK_ID ||
      process.env.GOOGLE_CLOUD_PROJECT ||
      process.env.GCLOUD_PROJECT
  );

  if (!serviceAccountRaw && !hasSplitCredentials && !credsPath && !hasRuntimeAdc) {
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
      } else if (credsPath) {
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
  | 'PUSH_DISPATCH'
  | 'HOD_EMAIL_CHANGE'
  | 'HOD_FORGOT_PASSWORD'
  | 'GUARD_PASSWORD_RESET'
  | 'TG_REJECT';

export interface AuthoritativeHodRecord {
  uid: string;
  email: string;
  displayName: string;
  source: 'PRIMARY_DOC' | 'LEGACY_FALLBACK';
}

export async function resolveAuthoritativeHod(
  db: AdminFirestore
): Promise<AuthoritativeHodRecord | null> {
  const primarySnap = await db.collection('admins').doc('primary').get();
  if (primarySnap.exists) {
    const p = primarySnap.data() || {};
    const uid = String(p.uid || '').trim();
    const email = String(p.email || '').trim().toLowerCase();
    if (!uid || !email) return null;

    const userSnap = await db.collection('users').doc(uid).get();
    if (userSnap.exists) {
      const u = userSnap.data() || {};
      if (u.role !== 'HOD' || u.accountStatus !== 'ACTIVE') {
        return null;
      }
    }

    const displayName =
      String(p.displayName || userSnap.data()?.displayName || 'Dr. Vivek Sharma (HOD)').trim() ||
      'Dr. Vivek Sharma (HOD)';

    return {
      uid,
      email,
      displayName,
      source: 'PRIMARY_DOC',
    };
  }

  // Legacy/bootstrap fallback before admins/primary exists
  const usersSnap = await db
    .collection('users')
    .where('role', '==', 'HOD')
    .where('loginId', '==', FIXED_HOD_EMAIL)
    .where('accountStatus', '==', 'ACTIVE')
    .limit(5)
    .get();

  for (const docSnap of usersSnap.docs) {
    const adminDoc = await db.collection('admins').doc(docSnap.id).get();
    if (adminDoc.exists) {
      return {
        uid: docSnap.id,
        email: FIXED_HOD_EMAIL,
        displayName: String(docSnap.data()?.displayName || 'Dr. Vivek Sharma (HOD)'),
        source: 'LEGACY_FALLBACK',
      };
    }
  }

  return null;
}

export async function verifyAuthoritativeHodCaller(
  adminRes: Extract<AdminResolution, { ok: true }>,
  decoded: {
    uid: string;
    email?: string;
    email_verified?: boolean;
    firebase?: { sign_in_provider?: string };
  }
): Promise<
  | { ok: true; uid: string; email: string; displayName: string }
  | { ok: false; status: number; error: string }
> {
  const callerEmail = String(decoded.email || '').trim().toLowerCase();
  const signInProvider = decoded.firebase?.sign_in_provider;
  if (signInProvider !== 'password' || decoded.email_verified !== true || !callerEmail) {
    return {
      ok: false,
      status: 403,
      error: 'Only a verified password-authenticated institutional HOD session is permitted.',
    };
  }

  const [primaryDoc, adminDoc, callerUserDoc] = await Promise.all([
    adminRes.db.collection('admins').doc('primary').get(),
    adminRes.db.collection('admins').doc(decoded.uid).get(),
    adminRes.db.collection('users').doc(decoded.uid).get(),
  ]);

  if (
    !callerUserDoc.exists ||
    callerUserDoc.data()?.role !== 'HOD' ||
    callerUserDoc.data()?.accountStatus !== 'ACTIVE'
  ) {
    return {
      ok: false,
      status: 403,
      error: 'Authoritative HOD user verification failed.',
    };
  }

  if (primaryDoc.exists) {
    const p = primaryDoc.data() || {};
    const primaryUid = String(p.uid || '').trim();
    const primaryEmail = String(p.email || '').trim().toLowerCase();
    if (primaryUid !== decoded.uid || primaryEmail !== callerEmail) {
      return {
        ok: false,
        status: 403,
        error: 'Only the active authoritative institutional HOD account may perform this action.',
      };
    }
  } else if (callerEmail !== FIXED_HOD_EMAIL || !adminDoc.exists) {
    return {
      ok: false,
      status: 403,
      error: 'Authoritative HOD admin verification failed.',
    };
  }

  return {
    ok: true,
    uid: decoded.uid,
    email: callerEmail,
    displayName: String(
      callerUserDoc.data()?.displayName || primaryDoc.data()?.displayName || 'Dr. Vivek Sharma (HOD)'
    ),
  };
}

const PROTECTED_HOD_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedProtectedHodEmail: { email: string | null; fetchedAt: number } | null = null;

export function clearProtectedHodEmailCache(): void {
  cachedProtectedHodEmail = null;
}

export async function isProtectedHodEmail(
  db: AdminFirestore,
  rawEmail: string
): Promise<boolean> {
  const clean = String(rawEmail || '').trim().toLowerCase();
  if (!clean) return false;
  if (clean === FIXED_HOD_EMAIL) return true;
  const now = Date.now();
  if (
    !cachedProtectedHodEmail ||
    now - cachedProtectedHodEmail.fetchedAt >= PROTECTED_HOD_CACHE_TTL_MS
  ) {
    const hod = await resolveAuthoritativeHod(db);
    cachedProtectedHodEmail = {
      email: hod?.email ?? null,
      fetchedAt: now,
    };
  }
  return Boolean(cachedProtectedHodEmail.email && cachedProtectedHodEmail.email === clean);
}

export const DEFAULT_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export async function enforceSharedRateLimit(
  db: AdminFirestore,
  limitId: string,
  scope: SharedRateLimitScope,
  maxCount: number,
  windowMs = DEFAULT_RATE_LIMIT_WINDOW_MS
): Promise<boolean> {
  const { FieldValue, Timestamp } = await import('firebase-admin/firestore');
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
        expiresAt: Timestamp.fromMillis(now + windowMs),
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
        expiresAt: Timestamp.fromMillis(now + windowMs),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return true;
    }

    if (count >= maxCount) {
      return false;
    }

    tx.update(ref, {
      count: count + 1,
      expiresAt: Timestamp.fromMillis((windowStartedAt || now) + windowMs),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  });
}
