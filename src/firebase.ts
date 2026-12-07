import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import {
  getAuth,
  initializeAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  inMemoryPersistence,
  Auth,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  persistentSingleTabManager,
  memoryLocalCache,
  Firestore,
  Timestamp,
} from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';
import { getStorage, type FirebaseStorage } from 'firebase/storage';
import { initializeAppCheck, ReCaptchaV3Provider } from 'firebase/app-check';
import firebaseConfig from '../firebase-applet-config.json';

export type FirestorePersistenceMode =
  | 'multi-tab-indexeddb'
  | 'single-tab-indexeddb'
  | 'memory-cache'
  | 'default-fallback';

export interface FirestorePersistenceInfo {
  mode: FirestorePersistenceMode;
  databaseId: string;
  persistent: boolean;
  multiTab: boolean;
  fallbackReason?: string;
  initializedAt: number;
}

// Initialize primary Firebase App from provisioned firebase-applet-config.json
export const app = !getApps().length ? initializeApp(firebaseConfig) : getApp();

let firestorePersistenceInfo: FirestorePersistenceInfo = {
  mode: 'memory-cache',
  databaseId: firebaseConfig.firestoreDatabaseId,
  persistent: false,
  multiTab: false,
  initializedAt: Date.now(),
};

function canUseIndexedDbPersistence(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof indexedDB !== 'undefined' &&
    typeof navigator !== 'undefined'
  );
}

/**
 * Initialize a single Firestore instance for the entire app lifecycle targeting the
 * provisioned named database, preferring multi-tab IndexedDB persistence with graceful
 * single-tab -> memory -> default fallbacks so private mode / Safari / quota failures
 * never break application startup.
 */
function initializeFirestoreWithPersistence(): Firestore {
  const databaseId = firebaseConfig.firestoreDatabaseId;
  const now = Date.now();

  if (canUseIndexedDbPersistence()) {
    try {
      const instance = initializeFirestore(
        app,
        {
          localCache: persistentLocalCache({
            tabManager: persistentMultipleTabManager(),
          }),
          experimentalAutoDetectLongPolling: true,
        },
        databaseId
      );
      firestorePersistenceInfo = {
        mode: 'multi-tab-indexeddb',
        databaseId,
        persistent: true,
        multiTab: true,
        initializedAt: now,
      };
      if (import.meta.env?.DEV) {
        console.info('[Firebase] Persistent multi-tab IndexedDB cache active.', { databaseId });
      }
      return instance;
    } catch (multiTabErr) {
      const multiReason =
        multiTabErr instanceof Error ? multiTabErr.message : String(multiTabErr || '');
      try {
        const instance = initializeFirestore(
          app,
          {
            localCache: persistentLocalCache({
              tabManager: persistentSingleTabManager({}),
            }),
            experimentalAutoDetectLongPolling: true,
          },
          databaseId
        );
        firestorePersistenceInfo = {
          mode: 'single-tab-indexeddb',
          databaseId,
          persistent: true,
          multiTab: false,
          fallbackReason: multiReason,
          initializedAt: now,
        };
        if (import.meta.env?.DEV) {
          console.warn(
            '[Firebase] Multi-tab persistence unavailable; fell back to single-tab IndexedDB.',
            multiReason
          );
        }
        return instance;
      } catch (singleTabErr) {
        const singleReason =
          singleTabErr instanceof Error ? singleTabErr.message : String(singleTabErr || '');
        try {
          const instance = initializeFirestore(
            app,
            {
              localCache: memoryLocalCache(),
              experimentalAutoDetectLongPolling: true,
            },
            databaseId
          );
          firestorePersistenceInfo = {
            mode: 'memory-cache',
            databaseId,
            persistent: false,
            multiTab: false,
            fallbackReason: singleReason || multiReason,
            initializedAt: now,
          };
          if (import.meta.env?.DEV) {
            console.warn(
              '[Firebase] IndexedDB persistence unavailable; using in-memory cache.',
              singleReason || multiReason
            );
          }
          return instance;
        } catch (memoryErr) {
          const fallbackInstance = getFirestore(app, databaseId);
          firestorePersistenceInfo = {
            mode: 'default-fallback',
            databaseId,
            persistent: false,
            multiTab: false,
            fallbackReason:
              memoryErr instanceof Error ? memoryErr.message : singleReason || multiReason,
            initializedAt: now,
          };
          return fallbackInstance;
        }
      }
    }
  }

  try {
    const instance = initializeFirestore(
      app,
      {
        localCache: memoryLocalCache(),
        experimentalAutoDetectLongPolling: true,
      },
      databaseId
    );
    firestorePersistenceInfo = {
      mode: 'memory-cache',
      databaseId,
      persistent: false,
      multiTab: false,
      fallbackReason: 'IndexedDB not present in current runtime',
      initializedAt: now,
    };
    return instance;
  } catch {
    const fallbackInstance = getFirestore(app, databaseId);
    firestorePersistenceInfo = {
      mode: 'default-fallback',
      databaseId,
      persistent: false,
      multiTab: false,
      fallbackReason: 'Reused existing default Firestore instance',
      initializedAt: now,
    };
    return fallbackInstance;
  }
}

export const db: Firestore = initializeFirestoreWithPersistence();

export function getFirestorePersistenceInfo(): FirestorePersistenceInfo {
  return { ...firestorePersistenceInfo };
}

export function isBrowserOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

let cachedStorageInstance: FirebaseStorage | null | undefined;

export function getOptionalFirebaseStorage(): FirebaseStorage | null {
  if (cachedStorageInstance !== undefined) {
    return cachedStorageInstance;
  }
  if (!firebaseConfig.storageBucket) {
    cachedStorageInstance = null;
    return null;
  }
  try {
    cachedStorageInstance = getStorage(app);
  } catch {
    cachedStorageInstance = null;
  }
  return cachedStorageInstance;
}

// Initialize Auth with explicit device-local persistence (IndexedDB -> browser persistence fallback)
// so returning users on this device enter directly into their own active session
export const auth: Auth = (() => {
  try {
    return initializeAuth(app, {
      persistence: [indexedDBLocalPersistence, browserLocalPersistence],
    });
  } catch {
    return getAuth(app);
  }
})();

// Initialize Cloud Functions client (note: deployment requires Blaze billing; Spark stays undeployed)
export const functions = getFunctions(app, 'asia-south1');

// Optional Firebase App Check (activates automatically if reCAPTCHA site key is configured)
const recaptchaKey =
  import.meta.env.VITE_FIREBASE_RECAPTCHA_SITE_KEY ||
  firebaseConfig.recaptchaSiteKey ||
  '';

if (typeof window !== 'undefined' && recaptchaKey) {
  try {
    initializeAppCheck(app, {
      provider: new ReCaptchaV3Provider(recaptchaKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    console.warn('[Firebase App Check] Initialization skipped:', err);
  }
}

/**
 * Isolated secondary Auth instance in memory for HOD account provisioning
 * without displacing the currently signed-in HOD session.
 */
export function getProvisioningAuth(): Auth {
  const existingSecondary = getApps().find((a: FirebaseApp) => a.name === 'provisioning');
  const secondaryApp = existingSecondary || initializeApp(firebaseConfig, 'provisioning');
  try {
    return initializeAuth(secondaryApp, { persistence: inMemoryPersistence });
  } catch {
    return getAuth(secondaryApp);
  }
}

/**
 * Isolated secondary Auth instance in memory strictly for verifying ownership
 * of a Student/TG's personal recovery email via Firebase Email Link without
 * replacing or signing out the primary institutional (@sistec.com / @tg.com) session.
 */
export function getRecoveryAuth(): Auth {
  const existingRecovery = getApps().find((a: FirebaseApp) => a.name === 'recovery-verifier');
  const recoveryApp = existingRecovery || initializeApp(firebaseConfig, 'recovery-verifier');
  try {
    return initializeAuth(recoveryApp, { persistence: inMemoryPersistence });
  } catch {
    return getAuth(recoveryApp);
  }
}

export const FIREBASE_AUTH_DOMAIN = firebaseConfig.authDomain;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

type ResourceExhaustedListener = (active: boolean) => void;
const resourceExhaustedListeners = new Set<ResourceExhaustedListener>();
let resourceExhaustedActive = false;

export function isResourceExhaustedError(error: unknown): boolean {
  const code =
    error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code.trim().toLowerCase()
      : '';
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    code === 'resource-exhausted' ||
    msg.includes('resource-exhausted') ||
    msg.includes('resource exhausted') ||
    msg.includes('quota exceeded')
  );
}

export function reportResourceExhausted(): void {
  resourceExhaustedActive = true;
  resourceExhaustedListeners.forEach((cb) => {
    try {
      cb(true);
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function clearResourceExhausted(): void {
  resourceExhaustedActive = false;
  resourceExhaustedListeners.forEach((cb) => {
    try {
      cb(false);
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function isResourceExhaustedActive(): boolean {
  return resourceExhaustedActive;
}

export function subscribeResourceExhausted(cb: ResourceExhaustedListener): () => void {
  resourceExhaustedListeners.add(cb);
  cb(resourceExhaustedActive);
  return () => {
    resourceExhaustedListeners.delete(cb);
  };
}

export function logFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): FirestoreErrorInfo {
  if (isResourceExhaustedError(error)) {
    reportResourceExhausted();
  }
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  return errInfo;
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo = logFirestoreError(error, operationType, path);
  throw new Error(JSON.stringify(errInfo));
}

export function timestampToMillis(value: unknown, fallback = Date.now()): number {
  if (typeof value === 'number') return value;
  if (value instanceof Timestamp) return value.toMillis();
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis: () => number }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis();
  }
  return fallback;
}

export const ACTIVE_PROJECT_ID = firebaseConfig.projectId;
export const ACTIVE_DATABASE_ID = firebaseConfig.firestoreDatabaseId;
