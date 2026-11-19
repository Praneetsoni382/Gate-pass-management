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

let cachedAppletConfig: FirebaseAppletConfig | null = null;
let cachedAdminApp: AdminApp | null = null;

export function loadAppletConfig(): FirebaseAppletConfig {
  if (cachedAppletConfig) return cachedAppletConfig;

  const cwdCandidate = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(cwdCandidate)) {
    cachedAppletConfig = JSON.parse(fs.readFileSync(cwdCandidate, 'utf8')) as FirebaseAppletConfig;
    return cachedAppletConfig;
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
  } catch (err) {
    throw new Error(
      `Unable to load firebase-applet-config.json: ${err instanceof Error ? err.message : String(err)}`
    );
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
    parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
  }
  return parsed;
}

export function getAdminServices(): AdminResolution {
  const appletConfig = loadAppletConfig();
  const serviceAccountRaw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  const credsPath = (process.env.GOOGLE_APPLICATION_CREDENTIALS || '').trim();

  if (!serviceAccountRaw && !credsPath) {
    return {
      ok: false,
      code: 'MISSING_ADMIN_CREDENTIALS',
      message:
        'Firebase Admin SDK credentials are not configured on the server. Set FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS for project ai-studio-project-gatepass.',
      missingConfig: ['FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS'],
    };
  }

  try {
    if (!cachedAdminApp) {
      const existing = getApps().find((a) => a.name === 'gatepass-backend');
      if (existing) {
        cachedAdminApp = existing;
      } else if (serviceAccountRaw) {
        const parsedSa = parseServiceAccountJson(serviceAccountRaw);
        cachedAdminApp = initializeApp(
          {
            credential: cert(parsedSa),
            projectId: appletConfig.projectId,
          },
          'gatepass-backend'
        );
      } else {
        const resolvedPath = path.resolve(process.cwd(), credsPath);
        if (fs.existsSync(resolvedPath)) {
          const parsedFile = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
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
    const db = getFirestore(cachedAdminApp, appletConfig.firestoreDatabaseId);
    const messaging = getMessaging(cachedAdminApp);
    return { ok: true, adminApp: cachedAdminApp, adminAuth, db, messaging, appletConfig };
  } catch (err) {
    return {
      ok: false,
      code: 'ADMIN_INIT_FAILED',
      message:
        err instanceof Error
          ? `Failed to initialize Firebase Admin SDK: ${err.message}`
          : 'Failed to initialize Firebase Admin SDK.',
      missingConfig: ['Valid FIREBASE_SERVICE_ACCOUNT_JSON or GOOGLE_APPLICATION_CREDENTIALS'],
    };
  }
}
