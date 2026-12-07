import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  sendSignInLinkToEmail,
  isSignInWithEmailLink,
  signInWithEmailLink,
  getAdditionalUserInfo,
  deleteUser,
  updatePassword,
  updateProfile,
  reauthenticateWithCredential,
  EmailAuthProvider,
  signOut,
  User,
} from 'firebase/auth';
import {
  collection,
  doc,
  documentId,
  getCountFromServer,
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  setDoc,
  updateDoc,
  writeBatch,
  serverTimestamp,
  onSnapshot,
  Unsubscribe,
  DocumentReference,
  QueryDocumentSnapshot,
  DocumentData,
} from 'firebase/firestore';
import {
  auth,
  db,
  getProvisioningAuth,
  getRecoveryAuth,
  FIREBASE_AUTH_DOMAIN,
  OperationType,
  handleFirestoreError,
  isResourceExhaustedActive,
  isResourceExhaustedError,
  logFirestoreError,
  timestampToMillis,
} from '../firebase';
import {
  saveProvisioningJob,
  ProvisioningBufferJob,
} from '../utils/provisioningBufferStorage';
import {
  UserAccount,
  AccountInvite,
  StudentProfile,
  TGProfile,
  TGDirectoryEntry,
  AcademicBatch,
  createGuardSchema,
  changePasswordSchema,
} from '../types';
import { batchService } from './batchService';
import { pushService } from './pushService';
import { clearGuardScanSessionCache } from './guardScanService';
import {
  CapturedPhotoAsset,
  PHOTO_VERSIONS_COL,
  buildPhotoVersionPayload,
  clearPhotoCache,
  estimateBase64ByteLength,
  isValidJpegDataUrl,
  seedPhotoCache,
  tryUploadPhotoToStorageIfAvailable,
} from './photoService';
import {
  generateStudentLoginId,
  generateTGLoginId,
  makeSafeDocId,
} from '../utils/idGenerator';
import { ImportedStudentRow, ImportedTGRow } from './excelService';
import { normalizeBatchMatch } from '../utils/vaultHelpers';
import { formatUserErrorMessage } from '../utils/errorMessage';
import {
  CACHE_TTL_PRESETS,
  cacheInvalidationService,
  firestoreCacheService,
  listenerManager,
  quotaDiagnosticsService,
  requestDeduplicationService,
  type SerializableQueryCursor,
  type StreamSyncMetadata,
} from './cache';

export const FIXED_HOD_EMAIL = 'praneetsoni20480@gmail.com';

export interface PurgeUserResult {
  targetUid: string;
  targetName: string;
  targetLoginId: string;
  expectedRole: 'STUDENT' | 'TG';
  purgedFirestoreDocs: number;
  authDeleted: boolean;
  authNotice?: string;
}

export interface PurgeBatchResult {
  batchId: string;
  batchName: string;
  purgedStudentsCount: number;
  purgedRequestsCount: number;
  purgedFirestoreDocs: number;
  authDeletedCount: number;
  authDeleted: boolean;
  authNotice?: string;
}

export interface PurgeAllTGsResult {
  purgedTgsCount: number;
  purgedPendingRequestsCount: number;
  purgedFirestoreDocs: number;
  authDeletedCount: number;
  authDeleted: boolean;
  authNotice?: string;
}

export class BackendConfigurationError extends Error {
  public readonly code: string;
  public readonly missingConfig: string[];

  constructor(code: string, message: string, missingConfig: string[] = []) {
    super(message);
    this.name = 'BackendConfigurationError';
    this.code = code;
    this.missingConfig = missingConfig;
  }
}

export interface RecoveryBackendStatus {
  ok: boolean;
  adminSdkConfigured: boolean;
  emailProviderConfigured: boolean;
  emailProvider: 'BREVO' | 'RESEND' | 'SMTP' | null;
  missingConfig: string[];
  hmacSecretConfigured: boolean;
}

const USERS_COL = 'users';
const ADMINS_COL = 'admins';
const INVITES_COL = 'invites';
const TG_DIR_COL = 'tgDirectory';
const TG_PROFILES_COL = 'tgProfiles';
const STUDENT_PROFILES_COL = 'studentProfiles';

export interface AuthResolutionResult {
  user: UserAccount | null;
  needsEmailVerification?: boolean;
  firebaseEmail?: string | null;
  error?: string;
}

export interface ProvisionedCredentialRecord {
  fullName: string;
  loginId: string;
  temporaryPassword: string;
  role: string;
  branch?: string;
  batchName?: string;
  branchOrScope: string;
}

export interface FailedProvisionRecord {
  rowNumber: number;
  fullName: string;
  loginId: string;
  error: string;
}

export interface ProvisionProgress {
  processed: number;
  total: number;
  succeeded: number;
  failed: number;
  mode: 'SERVER_ADMIN' | 'CLIENT_PACED';
  currentChunk: number;
  totalChunks: number;
}

function mapUserDoc(data: Record<string, unknown>, uid: string): UserAccount {
  return {
    uid: (data.uid as string) || uid,
    loginId: data.loginId as string,
    role: data.role as UserAccount['role'],
    displayName: data.displayName as string,
    accountStatus: data.accountStatus as UserAccount['accountStatus'],
    profileCompleted: Boolean(data.profileCompleted),
    mustChangePassword: Boolean(data.mustChangePassword),
    recoveryEmail: data.recoveryEmail as string | undefined,
    recoveryEmailVerified: Boolean(data.recoveryEmailVerified),
    inviteId: data.inviteId as string | undefined,
    createdBy: typeof data.createdBy === 'string' ? data.createdBy : undefined,
    createdAt: timestampToMillis(data.createdAt),
    updatedAt: timestampToMillis(data.updatedAt),
  };
}

function mapStudentProfileDoc(d: Record<string, unknown>, id: string): StudentProfile {
  return {
    uid: (d.uid as string) || id,
    loginId: d.loginId as string,
    fullName: d.fullName as string,
    contactNumber: d.contactNumber as string,
    branch: d.branch as string,
    batchId: d.batchId as string,
    batchName: d.batchName as string,
    assignedTgUid: d.assignedTgUid as string,
    assignedTgName: d.assignedTgName as string,
    parentContact: d.parentContact as string,
    photoVersionId: typeof d.photoVersionId === 'string' ? d.photoVersionId : undefined,
    photoUpdatedAt: d.photoUpdatedAt ? timestampToMillis(d.photoUpdatedAt) : undefined,
    photoUrl: typeof d.photoUrl === 'string' ? d.photoUrl : undefined,
    photoPath: typeof d.photoPath === 'string' ? d.photoPath : undefined,
    recoveryEmail: (d.recoveryEmail as string) || '',
    recoveryEmailVerified: Boolean(d.recoveryEmailVerified),
    profileCompletedAt: timestampToMillis(d.profileCompletedAt),
    createdAt: timestampToMillis(d.createdAt),
    updatedAt: timestampToMillis(d.updatedAt),
  };
}

interface CachedHodCounts {
  totalStudents: number;
  totalTGs: number;
}

export interface HodStudentsPageResult {
  users: UserAccount[];
  invites: AccountInvite[];
  profiles: StudentProfile[];
  cursor: QueryDocumentSnapshot<DocumentData> | null;
  serializedCursor?: SerializableQueryCursor | null;
  hasMore: boolean;
  /** True when student profile documents could not be read (e.g. rules not deployed). */
  profilesUnavailable?: boolean;
}

export interface HodTgsPageResult {
  users: UserAccount[];
  profiles: TGProfile[];
  cursor: QueryDocumentSnapshot<DocumentData> | null;
  serializedCursor?: SerializableQueryCursor | null;
  hasMore: boolean;
}

export interface HodGuardsPageResult {
  guards: UserAccount[];
  cursor: QueryDocumentSnapshot<DocumentData> | null;
  serializedCursor?: SerializableQueryCursor | null;
  hasMore: boolean;
}

interface StudentRosterProjection {
  id: string;
  role: 'STUDENT';
  displayName: string;
  loginId: string;
  branch?: string;
  batchId?: string;
  batchName?: string;
  claimedByUid?: string;
}

function isLiveQuerySnapshot(
  cursor: QueryDocumentSnapshot<DocumentData> | SerializableQueryCursor | null | undefined
): cursor is QueryDocumentSnapshot<DocumentData> {
  return Boolean(
    cursor &&
      typeof cursor === 'object' &&
      'data' in cursor &&
      typeof (cursor as QueryDocumentSnapshot<DocumentData>).data === 'function'
  );
}

function toIdCursor(
  snap: QueryDocumentSnapshot<DocumentData> | null | undefined
): SerializableQueryCursor | null {
  return snap ? { id: snap.id } : null;
}

function toStudentRosterProjection(inv: AccountInvite): StudentRosterProjection {
  return {
    id: inv.id,
    role: 'STUDENT',
    displayName: inv.displayName || '',
    loginId: inv.loginId || '',
    branch: inv.branch,
    batchId: inv.batchId,
    batchName: inv.batchName,
    claimedByUid: inv.claimedByUid,
  };
}

function rosterProjectionToInvite(p: StudentRosterProjection): AccountInvite {
  return {
    id: p.id,
    role: 'STUDENT',
    loginId: p.loginId || '',
    displayName: p.displayName || '',
    branch: p.branch,
    batchId: p.batchId,
    batchName: p.batchName,
    status: p.claimedByUid ? 'CLAIMED' : 'PENDING',
    claimedByUid: p.claimedByUid,
    createdBy: '',
    createdAt: 0,
    updatedAt: 0,
  };
}

const PROVISIONED_LOOKUP_TTL_MS = 10 * 60 * 1000;

export interface ProvisionedLookupResult {
  loginIds: Set<string>;
  studentKeys: Set<string>;
  tgNames: Set<string>;
}

let cacheEpoch = 0;
let cachedTgDirectory: TGProfile[] | null = null;
let cachedHodCounts: CachedHodCounts | null = null;
let cachedStaleHodUsers: UserAccount[] | null = null;
let cachedBatchCounts: Map<string, number> | null = null;
let cachedBatchCountsKey = '';
let cachedAllStudentsPage: HodStudentsPageResult | null = null;
const cachedBatchStudentsMap = new Map<string, HodStudentsPageResult>();
const cachedStudentSearchResults = new Map<string, HodStudentsPageResult>();
let cachedTgsPage: HodTgsPageResult | null = null;
let cachedGuardsPage: HodGuardsPageResult | null = null;
let cachedProvisionedLookup: ProvisionedLookupResult | null = null;
let cachedProvisionedLookupAt = 0;

let inFlightTgDirectoryPromise: Promise<TGProfile[]> | null = null;
let inFlightHodCountsPromise: Promise<CachedHodCounts> | null = null;
let inFlightStaleHodUsersPromise: Promise<UserAccount[]> | null = null;
const inFlightBatchCountsMap = new Map<string, Promise<Map<string, number>>>();
const inFlightStudentsPageMap = new Map<string, Promise<HodStudentsPageResult>>();
const inFlightStudentSearchMap = new Map<string, Promise<HodStudentsPageResult>>();
const inFlightTgsPageMap = new Map<string, Promise<HodTgsPageResult>>();
const inFlightGuardsPageMap = new Map<string, Promise<HodGuardsPageResult>>();
let inFlightProvisionedLookupPromise: Promise<ProvisionedLookupResult> | null = null;

function cloneProvisionedLookup(lookup: ProvisionedLookupResult): ProvisionedLookupResult {
  return {
    loginIds: new Set(lookup.loginIds),
    studentKeys: new Set(lookup.studentKeys),
    tgNames: new Set(lookup.tgNames),
  };
}

export function clearHodSessionCaches(broadcast = true): void {
  cacheEpoch += 1;
  cachedTgDirectory = null;
  cachedHodCounts = null;
  cachedStaleHodUsers = null;
  cachedBatchCounts = null;
  cachedBatchCountsKey = '';
  cachedAllStudentsPage = null;
  cachedBatchStudentsMap.clear();
  cachedStudentSearchResults.clear();
  cachedTgsPage = null;
  cachedGuardsPage = null;
  cachedProvisionedLookup = null;
  cachedProvisionedLookupAt = 0;

  inFlightTgDirectoryPromise = null;
  inFlightHodCountsPromise = null;
  inFlightStaleHodUsersPromise = null;
  inFlightBatchCountsMap.clear();
  inFlightStudentsPageMap.clear();
  inFlightStudentSearchMap.clear();
  inFlightTgsPageMap.clear();
  inFlightGuardsPageMap.clear();
  inFlightProvisionedLookupPromise = null;

  batchService.clearBatchCache();
  void cacheInvalidationService.invalidate(
    [
      'batches',
      'tgDirectory',
      'students',
      'tgs',
      'guards',
      'hodCounts',
      'studentProfiles',
      'tgProfiles',
    ],
    { broadcast }
  );
}

function mapInviteDoc(d: Record<string, unknown>, id: string): AccountInvite {
  return {
    id: (d.id as string) || id,
    loginId: d.loginId as string,
    personalEmail: d.personalEmail as string | undefined,
    displayName: d.displayName as string,
    role: d.role as AccountInvite['role'],
    branch: d.branch as string | undefined,
    batchId: d.batchId as string | undefined,
    batchName: d.batchName as string | undefined,
    assignedBatchIds: (d.assignedBatchIds as string[] | undefined) || [],
    status: d.status as AccountInvite['status'],
    claimedByUid: d.claimedByUid as string | undefined,
    createdBy: d.createdBy as string,
    createdAt: timestampToMillis(d.createdAt),
    updatedAt: timestampToMillis(d.updatedAt),
  };
}

function mapTgProfileDoc(d: Record<string, unknown>, id: string): TGProfile {
  return {
    uid: (d.uid as string) || id,
    loginId: (d.loginId as string) || '',
    fullName: (d.fullName as string) || '',
    contactNumber: (d.contactNumber as string) || '',
    assignedBatchIds: (d.assignedBatchIds as string[]) || [],
    recoveryEmail: (d.recoveryEmail as string) || '',
    recoveryEmailVerified: Boolean(d.recoveryEmailVerified),
    profileCompletedAt: d.profileCompletedAt ? timestampToMillis(d.profileCompletedAt) : undefined,
    createdAt: timestampToMillis(d.createdAt),
    updatedAt: timestampToMillis(d.updatedAt),
  };
}

async function fetchDocsInChunksByIds(
  colName: string,
  ids: string[],
  fieldPath?: string
): Promise<QueryDocumentSnapshot<DocumentData>[]> {
  const uniqueIds = Array.from(new Set(ids.map((v) => v.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return [];
  const results: QueryDocumentSnapshot<DocumentData>[] = [];
  for (let i = 0; i < uniqueIds.length; i += 30) {
    const chunk = uniqueIds.slice(i, i + 30);
    const q = fieldPath
      ? query(collection(db, colName), where(fieldPath, 'in', chunk))
      : query(collection(db, colName), where(documentId(), 'in', chunk));
    const snap = await getDocs(q);
    results.push(...snap.docs);
  }
  return results;
}

async function getUserDocWithRetry(userRef: DocumentReference, retries = 2) {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await getDoc(userRef);
    } catch (err) {
      lastError = err;
      const code = (err as { code?: string })?.code || '';
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      const isTransient =
        code === 'unavailable' ||
        code === 'deadline-exceeded' ||
        msg.includes('offline') ||
        msg.includes('network');
      if (
        isResourceExhaustedActive() ||
        isResourceExhaustedError(err) ||
        !isTransient ||
        attempt === retries
      ) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastError;
}

async function getActiveAuthoritativeHodEmail(uid: string): Promise<string | null> {
  const primaryRef = doc(db, ADMINS_COL, 'primary');
  const primarySnap = await getDoc(primaryRef);
  if (primarySnap.exists()) {
    const data = primarySnap.data() || {};
    const primaryUid = String(data.uid || '').trim();
    const primaryEmail = String(data.email || '').trim().toLowerCase();
    if (primaryUid !== uid || !primaryEmail) return null;
    return primaryEmail;
  }
  const fbEmail = (auth.currentUser?.email || '').trim().toLowerCase();
  return fbEmail === FIXED_HOD_EMAIL ? FIXED_HOD_EMAIL : null;
}

async function requireActiveHodSession(): Promise<{
  uid: string;
  email: string;
  displayName: string;
}> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Only the authorized HOD account may perform this operation.');
  }
  const fbEmail = (user.email || '').trim().toLowerCase();
  const activeEmail = await getActiveAuthoritativeHodEmail(user.uid);
  if (!activeEmail || fbEmail !== activeEmail) {
    throw new Error('Only the authorized HOD account may perform this operation.');
  }
  const userSnap = await getDoc(doc(db, USERS_COL, user.uid));
  const displayName =
    String(userSnap.data()?.displayName || user.displayName || '').trim().slice(0, 100) ||
    'Dr. Vivek Sharma (HOD)';
  return { uid: user.uid, email: activeEmail, displayName };
}

export const authService = {
  subscribeAuthState(
    callback: (result: AuthResolutionResult) => void
  ): Unsubscribe {
    return onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        callback({ user: null });
        return;
      }
      try {
        const res = await this.resolveAuthenticatedUser(fbUser);
        callback(res);
      } catch (err) {
        callback({
          user: null,
          error: formatUserErrorMessage(err, 'Authentication resolution failed. Please try signing in again.'),
        });
      }
    });
  },

  async resolveAuthenticatedUser(fbUser: User): Promise<AuthResolutionResult> {
    const email = (fbUser.email || '').trim().toLowerCase();
    const usesPasswordProvider = fbUser.providerData.some(
      (p) => p.providerId === 'password'
    );
    const usesGoogleProvider = fbUser.providerData.some(
      (p) => p.providerId === 'google.com'
    );

    // Permanently reject Google Sign-In sessions across all roles (HOD, TG, Student)
    if (!usesPasswordProvider || (usesGoogleProvider && !usesPasswordProvider)) {
      await signOut(auth);
      return {
        user: null,
        error:
          'Google Sign-In is disabled across all roles. Sign in using your institutional Email and Password.',
      };
    }

    const userRef = doc(db, USERS_COL, fbUser.uid);
    let userSnap;
    try {
      userSnap = await getUserDocWithRetry(userRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `${USERS_COL}/${fbUser.uid}`);
    }

    const existingRole = userSnap.exists() ? String(userSnap.data()?.role || '') : '';

    // ── Authoritative HOD Identity Path (admins/primary with FIXED_HOD_EMAIL bootstrap fallback) ──
    if (email === FIXED_HOD_EMAIL || existingRole === 'HOD') {
      if (!fbUser.emailVerified) {
        return {
          user: null,
          needsEmailVerification: true,
          firebaseEmail: fbUser.email,
          error:
            'Your HOD email must be verified before accessing administrative controls. Click "Resend Email" to verify.',
        };
      }

      const primaryRef = doc(db, ADMINS_COL, 'primary');
      const adminRef = doc(db, ADMINS_COL, fbUser.uid);

      let primarySnap;
      let adminSnap;
      try {
        [primarySnap, adminSnap] = await Promise.all([
          getDoc(primaryRef),
          getDoc(adminRef),
        ]);
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, `${ADMINS_COL}/primary`);
      }

      if (primarySnap.exists()) {
        const p = primarySnap.data() || {};
        const primaryUid = String(p.uid || '').trim();
        const primaryEmail = String(p.email || '').trim().toLowerCase();
        if (primaryUid !== fbUser.uid || primaryEmail !== email) {
          await signOut(auth);
          return {
            user: null,
            error:
              'Unauthorized HOD identity. Only the active authoritative HOD account may access HOD controls.',
          };
        }
      } else if (email !== FIXED_HOD_EMAIL) {
        await signOut(auth);
        return {
          user: null,
          error:
            'Unauthorized HOD identity. Only the authorized institutional HOD email may access HOD controls.',
        };
      }

      if (userSnap.exists()) {
        const account = mapUserDoc(userSnap.data(), fbUser.uid);
        if (account.role !== 'HOD') {
          await signOut(auth);
          return {
            user: null,
            error: 'Unauthorized HOD identity.',
          };
        }
        if (account.accountStatus === 'DISABLED') {
          await signOut(auth);
          return { user: null, error: 'This account is disabled.' };
        }

        // Migrate legacy HOD session into admins/primary cleanly if missing
        if (!primarySnap.exists() || !adminSnap.exists()) {
          const syncBatch = writeBatch(db);
          const resolvedName =
            account.displayName?.trim().slice(0, 100) || 'Dr. Vivek Sharma (HOD)';
          if (!primarySnap.exists()) {
            syncBatch.set(primaryRef, {
              uid: fbUser.uid,
              email,
              displayName: resolvedName,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          if (!adminSnap.exists()) {
            syncBatch.set(adminRef, {
              uid: fbUser.uid,
              email,
              displayName: resolvedName,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          await syncBatch.commit().catch(() => {});
        }

        return { user: account };
      }

      // First Password-based login for the HOD account: initialize authoritative HOD records
      const displayName =
        (fbUser.displayName || '').trim().slice(0, 100) || 'Dr. Vivek Sharma (HOD)';
      const batch = writeBatch(db);
      if (!primarySnap.exists()) {
        batch.set(primaryRef, {
          uid: fbUser.uid,
          email,
          displayName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      if (!adminSnap.exists()) {
        batch.set(adminRef, {
          uid: fbUser.uid,
          email,
          displayName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      batch.set(userRef, {
        uid: fbUser.uid,
        loginId: email,
        role: 'HOD',
        displayName,
        accountStatus: 'ACTIVE',
        profileCompleted: true,
        mustChangePassword: false,
        recoveryEmail: email,
        recoveryEmailVerified: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, `${USERS_COL}/${fbUser.uid}`);
      }

      await batchService.seedDefaultBatchesIfEmpty(fbUser.uid);
      const fresh = await getDoc(userRef);
      return { user: mapUserDoc(fresh.data()!, fbUser.uid) };
    }

    // ── Provisioned Student / TG Path ──────────────────────────────────────
    if (!userSnap.exists()) {
      await signOut(auth);
      return {
        user: null,
        error:
          'This account has not been provisioned by the HOD. Please sign in with your HOD-issued credentials.',
      };
    }

    const account = mapUserDoc(userSnap.data(), fbUser.uid);

    if (account.accountStatus === 'DISABLED') {
      await signOut(auth);
      return {
        user: null,
        error: 'Your account has been disabled. Please contact HOD.',
      };
    }

    return { user: account };
  },

  async loginWithEmailPassword(
    loginId: string,
    password: string
  ): Promise<AuthResolutionResult> {
    const email = loginId.trim().toLowerCase();
    try {
      const cred = await signInWithEmailAndPassword(auth, email, password);
      return await this.resolveAuthenticatedUser(cred.user);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (
        code === 'auth/operation-not-allowed' ||
        code === 'auth/configuration-not-found'
      ) {
        return {
          user: null,
          error:
            'Institutional sign-in is temporarily unavailable. Please contact your department administrator.',
        };
      }
      if (
        code === 'auth/invalid-credential' ||
        code === 'auth/wrong-password' ||
        code === 'auth/user-not-found' ||
        code === 'auth/invalid-email'
      ) {
        // Generic error message so account existence is never leaked
        return {
          user: null,
          error: 'Invalid institutional login ID or password.',
        };
      }
      if (code === 'auth/too-many-requests') {
        return {
          user: null,
          error: 'Too many failed attempts. Please wait a few minutes and try again.',
        };
      }
      return {
        user: null,
        error: formatUserErrorMessage(err, 'Sign-in failed. Please try again.'),
      };
    }
  },

  async requestHodPasswordReset(
    emailInput: string
  ): Promise<{ sent: boolean; message: string; error?: string }> {
    const cleanEmail = emailInput.trim().toLowerCase();
    const neutralMsg =
      'If this email matches the registered institutional HOD account, password reset instructions have been sent.';
    const currentOrigin =
      typeof window !== 'undefined' ? window.location.origin : `https://${FIREBASE_AUTH_DOMAIN}`;

    try {
      const resp = await fetch('/api/recovery/hod-forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          origin: currentOrigin,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        return {
          sent: false,
          message: '',
          error: String(data.error || 'Could not process password reset request.'),
        };
      }
      if (data.deliveryMode === 'FIREBASE_CLIENT_RESET' || data.adminSdkConfigured === false) {
        if (data.deliveryMode === 'FIREBASE_CLIENT_RESET' || cleanEmail === FIXED_HOD_EMAIL) {
          await sendPasswordResetEmail(auth, cleanEmail).catch(() => {});
        }
        return {
          sent: true,
          message: String(data.message || neutralMsg),
        };
      }
      return {
        sent: true,
        message: String(data.message || neutralMsg),
      };
    } catch {
      if (cleanEmail === FIXED_HOD_EMAIL) {
        try {
          await sendPasswordResetEmail(auth, cleanEmail);
          return { sent: true, message: neutralMsg };
        } catch (err: unknown) {
          return {
            sent: false,
            message: '',
            error: formatUserErrorMessage(err, 'Failed to send password reset email.'),
          };
        }
      }
      return {
        sent: false,
        message: '',
        error: 'Could not reach the server to process password recovery.',
      };
    }
  },

  async sendHodPasswordReset(emailInput: string): Promise<{ sent: boolean; error?: string }> {
    const res = await this.requestHodPasswordReset(emailInput);
    return { sent: res.sent, error: res.error };
  },

  async updateHodDisplayName(uid: string, newDisplayName: string): Promise<{ displayName: string }> {
    const session = await requireActiveHodSession();
    if (session.uid !== uid) {
      throw new Error('Only the active authorized HOD account may update HOD profile details.');
    }

    const cleanName = newDisplayName.trim().slice(0, 100);
    if (cleanName.length < 2) {
      throw new Error('Display name must be at least 2 characters.');
    }

    if (auth.currentUser && auth.currentUser.uid === uid) {
      await updateProfile(auth.currentUser, { displayName: cleanName }).catch(() => {});
    }

    const primaryRef = doc(db, ADMINS_COL, 'primary');
    const primarySnap = await getDoc(primaryRef);
    const batch = writeBatch(db);

    batch.update(doc(db, USERS_COL, uid), {
      displayName: cleanName,
      updatedAt: serverTimestamp(),
    });

    if (primarySnap.exists()) {
      batch.update(primaryRef, {
        displayName: cleanName,
        updatedAt: serverTimestamp(),
      });
    }

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${USERS_COL}/${uid}`);
    }

    return { displayName: cleanName };
  },

  extractHodEmailVerificationToken(rawUrl: string): {
    token: string;
    newEmail?: string;
    uid?: string;
  } | null {
    const normalized = this.normalizeFirebaseVerificationUrl(rawUrl);
    if (!normalized) return null;
    try {
      const parsed = new URL(normalized);
      const token = (parsed.searchParams.get('token') || '').trim();
      const isHodVerify =
        parsed.searchParams.get('hodEmailVerify') === '1' ||
        Boolean(parsed.searchParams.get('newEmail'));
      if (token && isHodVerify) {
        return {
          token,
          newEmail: (parsed.searchParams.get('newEmail') || '').trim().toLowerCase() || undefined,
          uid: (parsed.searchParams.get('uid') || '').trim() || undefined,
        };
      }
      return null;
    } catch {
      return null;
    }
  },

  async sendHodEmailVerification(
    newEmail: string
  ): Promise<{ sent: boolean; sentTo: string; provider?: string }> {
    const session = await requireActiveHodSession();
    const cleanNewEmail = newEmail.trim().toLowerCase();

    if (!cleanNewEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanNewEmail)) {
      throw new Error('Enter a valid new email address for the HOD account.');
    }
    if (/@(sistec|tg)\.com$/i.test(cleanNewEmail)) {
      throw new Error('Student (@sistec.com) and TG (@tg.com) IDs cannot be used as the HOD login email.');
    }
    if (cleanNewEmail === session.email) {
      throw new Error('The entered email is already your active HOD login email.');
    }

    const currentOrigin =
      typeof window !== 'undefined' ? window.location.origin : `https://${FIREBASE_AUTH_DOMAIN}`;
    const idToken = await auth.currentUser!.getIdToken();

    const resp = await fetch('/api/recovery/send-hod-email-verification', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        newEmail: cleanNewEmail,
        origin: currentOrigin,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 503 && data.code) {
        throw new BackendConfigurationError(
          String(data.code),
          String(data.error || 'Email verification service is not configured on the server.'),
          Array.isArray(data.missingConfig) ? data.missingConfig : []
        );
      }
      throw new Error(String(data.error || 'Failed to dispatch HOD verification email.'));
    }

    return {
      sent: true,
      sentTo: String(data.sentTo || cleanNewEmail).trim().toLowerCase(),
      provider: typeof data.provider === 'string' ? data.provider : undefined,
    };
  },

  async confirmHodEmailChange(params: {
    newEmail: string;
    verificationUrl: string;
    uid?: string;
  }): Promise<{ ok: true; uid: string; newEmail: string; requiresRelogin: boolean }> {
    const session = await requireActiveHodSession();
    const cleanUrl = this.normalizeFirebaseVerificationUrl(params.verificationUrl);
    const parsed = this.extractHodEmailVerificationToken(cleanUrl);
    if (!parsed) {
      throw new Error(
        'Invalid HOD email verification link. Open the link directly from your new email inbox or paste the full verification URL.'
      );
    }
    if (parsed.uid && parsed.uid !== session.uid) {
      throw new Error('This verification link belongs to a different institutional account.');
    }

    const cleanNewEmail = (params.newEmail || parsed.newEmail || '').trim().toLowerCase();
    if (!cleanNewEmail) {
      throw new Error('New HOD email address is required to complete verification.');
    }

    const idToken = await auth.currentUser!.getIdToken();
    const resp = await fetch('/api/recovery/confirm-hod-email-change', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        token: parsed.token,
        newEmail: cleanNewEmail,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) {
      if (resp.status === 503 && data.code) {
        throw new BackendConfigurationError(
          String(data.code),
          String(data.error || 'Server credentials are not configured.'),
          Array.isArray(data.missingConfig) ? data.missingConfig : []
        );
      }
      throw new Error(String(data.error || 'Failed to verify and update HOD email.'));
    }

    let requiresRelogin = false;
    try {
      if (auth.currentUser) {
        await auth.currentUser.reload();
        await auth.currentUser.getIdToken(true);
        const refreshedEmail = (auth.currentUser.email || '').trim().toLowerCase();
        if (refreshedEmail !== cleanNewEmail) {
          requiresRelogin = true;
        }
      } else {
        requiresRelogin = true;
      }
    } catch {
      requiresRelogin = true;
    }

    if (requiresRelogin) {
      clearPhotoCache();
      await signOut(auth).catch(() => {});
    }

    return {
      ok: true,
      uid: String(data.uid || session.uid),
      newEmail: cleanNewEmail,
      requiresRelogin,
    };
  },

  async resendVerificationEmail(): Promise<{ sent: boolean; error?: string }> {
    if (!auth.currentUser) {
      return { sent: false, error: 'No active authentication session.' };
    }
    try {
      await sendEmailVerification(auth.currentUser);
      return { sent: true };
    } catch (err: unknown) {
      return {
        sent: false,
        error: formatUserErrorMessage(err, 'Could not send verification email.'),
      };
    }
  },

  async reloadCurrentUser(): Promise<AuthResolutionResult> {
    if (!auth.currentUser) return { user: null };
    await auth.currentUser.reload();
    return this.resolveAuthenticatedUser(auth.currentUser);
  },

  async logout(): Promise<void> {
    const uid = auth.currentUser?.uid;
    listenerManager.unsubscribeAll();
    clearPhotoCache();
    clearGuardScanSessionCache();
    clearHodSessionCaches(false);
    await cacheInvalidationService.clearUserSession(uid, { broadcast: true }).catch(() => {});
    await pushService.unregisterCurrentDeviceOnLogout().catch(() => {});
    await signOut(auth).catch(() => {});
  },

  async changePassword(
    uid: string,
    newPassword: string,
    currentPassword?: string
  ): Promise<void> {
    if (!auth.currentUser || auth.currentUser.uid !== uid) {
      throw new Error('Authentication session mismatch. Please sign in again.');
    }

    try {
      await updatePassword(auth.currentUser, newPassword);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/requires-recent-login') {
        if (!currentPassword || !auth.currentUser.email) {
          throw new Error('REAUTH_REQUIRED');
        }
        try {
          const credential = EmailAuthProvider.credential(
            auth.currentUser.email,
            currentPassword
          );
          await reauthenticateWithCredential(auth.currentUser, credential);
          await updatePassword(auth.currentUser, newPassword);
        } catch (reauthErr: unknown) {
          const reauthCode = (reauthErr as { code?: string })?.code || '';
          if (
            reauthCode === 'auth/wrong-password' ||
            reauthCode === 'auth/invalid-credential'
          ) {
            throw new Error(
              'The current/temporary password you entered is incorrect. Please check and try again.'
            );
          }
          throw new Error(
            formatUserErrorMessage(reauthErr, 'Failed to verify session and update password.')
          );
        }
      } else {
        throw new Error(
          formatUserErrorMessage(err, 'Failed to update institutional password.')
        );
      }
    }

    const userSnap = await getDoc(doc(db, USERS_COL, uid));
    const userData = userSnap.data();
    if (userSnap.exists() && userData?.mustChangePassword !== false) {
      try {
        await updateDoc(doc(db, USERS_COL, uid), {
          mustChangePassword: false,
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `${USERS_COL}/${uid}`);
      }
    }
  },

  subscribeStudentProfile(
    uid: string,
    callback: (profile: StudentProfile | null) => void,
    onSyncMeta?: (meta: StreamSyncMetadata) => void
  ): Unsubscribe {
    const streamKey = `studentProfile:${uid}`;
    let active = true;
    let receivedLive = false;

    const unsub = listenerManager.subscribe<StudentProfile | null>(
      streamKey,
      (emit, emitError) =>
        onSnapshot(
          doc(db, STUDENT_PROFILES_COL, uid),
          (snap) => {
            if (!snap.exists()) {
              emit(null, {
                fromCache: snap.metadata.fromCache,
                hasPendingWrites: snap.metadata.hasPendingWrites,
              });
              return;
            }
            const mapped = mapStudentProfileDoc(snap.data(), snap.id);
            void firestoreCacheService.warmCache({
              key: streamKey,
              namespace: 'studentProfiles',
              store: 'profiles',
              uidScope: uid,
              ttlMs: CACHE_TTL_PRESETS.profile.ttlMs,
              swrMs: CACHE_TTL_PRESETS.profile.swrMs,
              value: mapped,
            });
            emit(mapped, {
              fromCache: snap.metadata.fromCache,
              hasPendingWrites: snap.metadata.hasPendingWrites,
            });
          },
          (error) => {
            logFirestoreError(error, OperationType.GET, `${STUDENT_PROFILES_COL}/${uid}`);
            emitError(error);
          }
        ),
      (profile, meta) => {
        receivedLive = true;
        callback(profile);
        onSyncMeta?.(meta);
      },
      { onSyncMeta }
    );

    void firestoreCacheService
      .readWarmOnly<StudentProfile>('profiles', streamKey)
      .then((warmProfile) => {
        if (!active || receivedLive || !warmProfile) return;
        callback(warmProfile);
      });

    return () => {
      active = false;
      unsub();
    };
  },

  subscribeTGProfile(
    uid: string,
    callback: (profile: TGProfile | null) => void,
    onSyncMeta?: (meta: StreamSyncMetadata) => void
  ): Unsubscribe {
    const streamKey = `tgProfile:${uid}`;
    let active = true;
    let receivedLive = false;

    const unsub = listenerManager.subscribe<TGProfile | null>(
      streamKey,
      (emit, emitError) =>
        onSnapshot(
          doc(db, TG_PROFILES_COL, uid),
          (snap) => {
            if (!snap.exists()) {
              emit(null, {
                fromCache: snap.metadata.fromCache,
                hasPendingWrites: snap.metadata.hasPendingWrites,
              });
              return;
            }
            const d = snap.data();
            const mapped: TGProfile = {
              uid: d.uid,
              loginId: d.loginId,
              fullName: d.fullName,
              contactNumber: d.contactNumber || '',
              assignedBatchIds: d.assignedBatchIds || [],
              recoveryEmail: d.recoveryEmail || '',
              recoveryEmailVerified: Boolean(d.recoveryEmailVerified),
              profileCompletedAt: d.profileCompletedAt
                ? timestampToMillis(d.profileCompletedAt)
                : undefined,
              createdAt: timestampToMillis(d.createdAt),
              updatedAt: timestampToMillis(d.updatedAt),
            };
            void firestoreCacheService.warmCache({
              key: streamKey,
              namespace: 'tgProfiles',
              store: 'profiles',
              uidScope: uid,
              ttlMs: CACHE_TTL_PRESETS.profile.ttlMs,
              swrMs: CACHE_TTL_PRESETS.profile.swrMs,
              value: mapped,
            });
            emit(mapped, {
              fromCache: snap.metadata.fromCache,
              hasPendingWrites: snap.metadata.hasPendingWrites,
            });
          },
          (error) => {
            logFirestoreError(error, OperationType.GET, `${TG_PROFILES_COL}/${uid}`);
            emitError(error);
          }
        ),
      (profile, meta) => {
        receivedLive = true;
        callback(profile);
        onSyncMeta?.(meta);
      },
      { onSyncMeta }
    );

    void firestoreCacheService
      .readWarmOnly<TGProfile>('profiles', streamKey)
      .then((warmProfile) => {
        if (!active || receivedLive || !warmProfile) return;
        callback(warmProfile);
      });

    return () => {
      active = false;
      unsub();
    };
  },

  async sendRecoveryEmailVerificationLink(
    recoveryEmail: string,
    targetUid: string
  ): Promise<{
    sent: boolean;
    redirectOrigin: string;
    usedFallbackAuthDomain: boolean;
    previewHost: string;
    provider?: 'BREVO' | 'RESEND' | 'SMTP' | 'FIREBASE';
  }> {
    const cleanEmail = recoveryEmail.trim().toLowerCase();
    const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
    const currentOrigin =
      typeof window !== 'undefined' ? window.location.origin : `https://${FIREBASE_AUTH_DOMAIN}`;

    // 1. Prefer server-configured external email provider (Brevo / Resend / SMTP) when active
    try {
      const backendStatus = await this.getRecoveryBackendStatus();
      if (backendStatus.emailProviderConfigured) {
        const idToken = auth.currentUser ? await auth.currentUser.getIdToken().catch(() => '') : '';
        const resp = await fetch('/api/recovery/send-profile-verification', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          body: JSON.stringify({
            recoveryEmail: cleanEmail,
            uid: targetUid,
            ...(auth.currentUser?.displayName?.trim()
              ? { displayName: auth.currentUser.displayName.trim() }
              : {}),
            ...(auth.currentUser?.email?.trim()
              ? { loginId: auth.currentUser.email.trim() }
              : {}),
            ...(currentOrigin ? { origin: currentOrigin } : {}),
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(
            String(data.error || 'Failed to send verification link via external email provider.')
          );
        }
        return {
          sent: true,
          redirectOrigin: String(data.redirectOrigin || currentOrigin),
          usedFallbackAuthDomain: false,
          previewHost: currentHost,
          provider: (data.provider as 'BREVO' | 'RESEND' | 'SMTP') || 'BREVO',
        };
      }
    } catch (err) {
      // If Brevo/provider was configured and explicitly rejected delivery, surface the error clearly
      if (err instanceof Error && !err.message.includes('Failed to fetch')) {
        throw err;
      }
    }

    // 2. Fallback to Firebase Auth Email Link when no external email provider is configured
    const recoveryAuth = getRecoveryAuth();
    const buildContinueUrl = (originBase: string) =>
      `${originBase}/?recoveryVerify=1&uid=${encodeURIComponent(targetUid)}&recoveryEmail=${encodeURIComponent(cleanEmail)}`;

    try {
      await sendSignInLinkToEmail(recoveryAuth, cleanEmail, {
        url: buildContinueUrl(currentOrigin),
        handleCodeInApp: true,
      });
      return {
        sent: true,
        redirectOrigin: currentOrigin,
        usedFallbackAuthDomain: false,
        previewHost: currentHost,
        provider: 'FIREBASE',
      };
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/unauthorized-continue-uri') {
        const fallbackOrigin = `https://${FIREBASE_AUTH_DOMAIN}`;
        await sendSignInLinkToEmail(recoveryAuth, cleanEmail, {
          url: buildContinueUrl(fallbackOrigin),
          handleCodeInApp: true,
        });
        return {
          sent: true,
          redirectOrigin: fallbackOrigin,
          usedFallbackAuthDomain: true,
          previewHost: currentHost,
          provider: 'FIREBASE',
        };
      }
      if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
        throw new Error(
          'Email link verification is currently unavailable. Please contact your system administrator.'
        );
      }
      if (code === 'auth/too-many-requests' || code === 'auth/quota-exceeded') {
        throw new Error(
          'Too many verification emails requested. Wait a few minutes before requesting another link.'
        );
      }
      throw err;
    }
  },

  normalizeFirebaseVerificationUrl(rawUrl: string): string {
    const trimmed = String(rawUrl || '').trim().replace(/^["'<]+|[>"']+$/g, '');
    if (!trimmed) return '';
    try {
      const parsed = new URL(trimmed);
      if (
        (parsed.hostname === 'www.google.com' || parsed.hostname === 'google.com') &&
        parsed.pathname === '/url'
      ) {
        const inner = parsed.searchParams.get('q') || parsed.searchParams.get('url');
        if (inner && /^https?:\/\//i.test(inner)) {
          return inner.trim();
        }
      }
      return parsed.toString();
    } catch {
      return trimmed;
    }
  },

  extractBrevoVerificationToken(rawUrl: string): {
    token: string;
    recoveryEmail?: string;
    uid?: string;
  } | null {
    const normalized = this.normalizeFirebaseVerificationUrl(rawUrl);
    if (!normalized) return null;
    try {
      const parsed = new URL(normalized);
      const token = (parsed.searchParams.get('token') || '').trim();
      const provider = (parsed.searchParams.get('provider') || '').trim().toLowerCase();
      const isRecoveryVerify = parsed.searchParams.get('recoveryVerify') === '1';
      if (token && (provider === 'brevo' || isRecoveryVerify)) {
        return {
          token,
          recoveryEmail: (parsed.searchParams.get('recoveryEmail') || '').trim().toLowerCase() || undefined,
          uid: (parsed.searchParams.get('uid') || '').trim() || undefined,
        };
      }
      return null;
    } catch {
      return null;
    }
  },

  isFirebaseEmailVerificationLink(url: string): boolean {
    if (!url || typeof url !== 'string') return false;
    try {
      const normalized = this.normalizeFirebaseVerificationUrl(url);
      return isSignInWithEmailLink(getRecoveryAuth(), normalized);
    } catch {
      return false;
    }
  },

  async completeRecoveryEmailLinkVerification(
    recoveryEmail: string,
    verificationUrl: string,
    expectedUid?: string
  ): Promise<{ verifiedEmail: string; provider?: 'BREVO' | 'FIREBASE' }> {
    const cleanEmail = recoveryEmail.trim().toLowerCase();
    const cleanUrl = this.normalizeFirebaseVerificationUrl(verificationUrl);

    // 1. Check for Brevo / external server-signed verification link first
    const brevoParsed = this.extractBrevoVerificationToken(cleanUrl);
    if (brevoParsed) {
      const idToken = auth.currentUser ? await auth.currentUser.getIdToken().catch(() => '') : '';
      const resp = await fetch('/api/recovery/verify-profile-token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          token: brevoParsed.token,
          recoveryEmail: cleanEmail,
          ...(expectedUid || brevoParsed.uid || auth.currentUser?.uid
            ? { uid: expectedUid || brevoParsed.uid || auth.currentUser?.uid }
            : {}),
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        throw new Error(
          String(data.error || 'Could not verify the email verification link. Request a fresh link.')
        );
      }
      return {
        verifiedEmail: String(data.verifiedEmail || cleanEmail).trim().toLowerCase(),
        provider: 'BREVO',
      };
    }

    // 2. Fallback: Firebase Email Link verification
    const recoveryAuth = getRecoveryAuth();
    if (!isSignInWithEmailLink(recoveryAuth, cleanUrl)) {
      throw new Error(
        'The pasted URL is not a valid email verification link. Copy the full verification URL from your email and paste it here.'
      );
    }

    try {
      const cred = await signInWithEmailLink(recoveryAuth, cleanEmail, cleanUrl);
      const confirmedEmail = (cred.user.email || '').trim().toLowerCase();
      const isNewShadowUser = Boolean(getAdditionalUserInfo(cred)?.isNewUser);

      // Clean up temporary verification-only shadow user immediately so zero extra Auth accounts remain
      if (isNewShadowUser) {
        await deleteUser(cred.user).catch(() => {});
      }
      await signOut(recoveryAuth).catch(() => {});

      if (!confirmedEmail || confirmedEmail !== cleanEmail) {
        throw new Error('Verified email address does not match the entered personal recovery email.');
      }

      return { verifiedEmail: confirmedEmail, provider: 'FIREBASE' };
    } catch (err: unknown) {
      await signOut(recoveryAuth).catch(() => {});
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/invalid-action-code' || code === 'auth/expired-action-code') {
        throw new Error(
          'This verification link has expired or has already been used. Send a fresh verification link.'
        );
      }
      if (code === 'auth/invalid-email') {
        throw new Error(
          'The entered personal recovery email does not match the address that received this verification link.'
        );
      }
      if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
        throw new Error(
          'Email verification could not be processed right now. Please contact your system administrator.'
        );
      }
      throw err;
    }
  },

  async finalizeStudentProfileWithVerifiedEmail(
    profile: Omit<StudentProfile, 'photoUrl' | 'photoPath'> & {
      recoveryEmail: string;
      photoAsset?: CapturedPhotoAsset;
      photoUrl?: string;
      photoPath?: string;
    }
  ): Promise<void> {
    const cleanRecoveryEmail = profile.recoveryEmail.trim().toLowerCase();
    const cleanName = profile.fullName.trim().slice(0, 100) || 'Student';
    const profileRef = doc(db, STUDENT_PROFILES_COL, profile.uid);
    const userRef = doc(db, USERS_COL, profile.uid);

    const resolvedAsset: CapturedPhotoAsset | null =
      profile.photoAsset ||
      (isValidJpegDataUrl(profile.photoUrl)
        ? {
            dataUrl: profile.photoUrl,
            contentType: 'image/jpeg',
            imageSizeBytes: estimateBase64ByteLength(profile.photoUrl),
            width: 320,
            height: 320,
          }
        : null);

    if (!resolvedAsset) {
      throw new Error('A valid captured live JPEG photograph is required to finalize registration.');
    }

    const { versionId, payload: photoVersionPayload } = buildPhotoVersionPayload(
      profile.uid,
      resolvedAsset
    );

    const batch = writeBatch(db);
    batch.set(doc(db, PHOTO_VERSIONS_COL, versionId), photoVersionPayload);
    batch.set(profileRef, {
      uid: profile.uid,
      loginId: profile.loginId,
      fullName: cleanName,
      contactNumber: profile.contactNumber.trim(),
      branch: profile.branch.trim().slice(0, 100),
      batchId: profile.batchId,
      batchName: profile.batchName.slice(0, 60),
      assignedTgUid: profile.assignedTgUid,
      assignedTgName: profile.assignedTgName.slice(0, 100),
      parentContact: profile.parentContact.trim(),
      photoVersionId: versionId,
      photoUpdatedAt: serverTimestamp(),
      recoveryEmail: cleanRecoveryEmail,
      recoveryEmailVerified: true,
      profileCompletedAt: serverTimestamp(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.update(userRef, {
      displayName: cleanName,
      profileCompleted: true,
      recoveryEmail: cleanRecoveryEmail,
      recoveryEmailVerified: true,
      updatedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
      quotaDiagnosticsService.recordWriteInitiated(`finalizeStudentProfile:${profile.uid}`, 3);
      seedPhotoCache(versionId, resolvedAsset.dataUrl);
      void tryUploadPhotoToStorageIfAvailable(profile.uid, versionId, resolvedAsset.dataUrl).then(
        (uploadedPath) => {
          if (uploadedPath) {
            void updateDoc(profileRef, { photoPath: uploadedPath }).catch(() => {});
          }
        }
      );
      await cacheInvalidationService.invalidate(['studentProfiles', 'students', 'hodCounts'], {
        uid: profile.uid,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `${STUDENT_PROFILES_COL}/${profile.uid}`);
    }
  },

  async finalizeTGProfileWithVerifiedEmail(params: {
    uid: string;
    fullName: string;
    contactNumber: string;
    recoveryEmail: string;
  }): Promise<void> {
    const cleanName = params.fullName.trim().slice(0, 100);
    const cleanRecoveryEmail = params.recoveryEmail.trim().toLowerCase();

    const batch = writeBatch(db);
    batch.update(doc(db, TG_PROFILES_COL, params.uid), {
      fullName: cleanName,
      contactNumber: params.contactNumber.trim(),
      recoveryEmail: cleanRecoveryEmail,
      recoveryEmailVerified: true,
      profileCompletedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    batch.update(doc(db, TG_DIR_COL, params.uid), {
      fullName: cleanName,
      updatedAt: serverTimestamp(),
    });

    batch.update(doc(db, USERS_COL, params.uid), {
      displayName: cleanName,
      profileCompleted: true,
      recoveryEmail: cleanRecoveryEmail,
      recoveryEmailVerified: true,
      updatedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
      quotaDiagnosticsService.recordWriteInitiated(`finalizeTgProfile:${params.uid}`, 3);
      await cacheInvalidationService.invalidate(['tgProfiles', 'tgs', 'tgDirectory', 'hodCounts'], {
        uid: params.uid,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${TG_PROFILES_COL}/${params.uid}`);
    }
  },

  async getRecoveryBackendStatus(forceRefresh = false): Promise<{
    ok: boolean;
    adminSdkConfigured: boolean;
    emailProviderConfigured: boolean;
    emailProvider: string | null;
    firebaseLinkResetAvailable: boolean;
    missingConfig: string[];
  }> {
    return firestoreCacheService.readThrough({
      key: 'recoveryBackendStatus:default',
      namespace: 'recoveryStatus',
      store: 'directories',
      ttlMs: CACHE_TTL_PRESETS.recoveryStatus.ttlMs,
      swrMs: CACHE_TTL_PRESETS.recoveryStatus.swrMs,
      forceRefresh,
      estimatedReadDocs: 0,
      fetcher: async () => {
        const resp = await fetch('/api/recovery/status');
        const data = await resp.json().catch(() => ({}));
        return {
          ok: Boolean(data.ok),
          adminSdkConfigured: Boolean(data.adminSdkConfigured),
          emailProviderConfigured: Boolean(data.emailProviderConfigured),
          emailProvider: typeof data.emailProvider === 'string' ? data.emailProvider : null,
          firebaseLinkResetAvailable: Boolean(data.firebaseLinkResetAvailable),
          missingConfig: Array.isArray(data.missingConfig) ? data.missingConfig : [],
        };
      },
    });
  },

  extractPasswordResetOobCode(rawUrl: string): string | null {
    const normalized = this.normalizeFirebaseVerificationUrl(rawUrl);
    if (!normalized) return null;
    try {
      const parsed = new URL(normalized);
      const mode = parsed.searchParams.get('mode');
      const code = parsed.searchParams.get('oobCode');
      if (mode === 'resetPassword' && code && code.trim().length >= 8) {
        return code.trim();
      }
      const continueUrl = parsed.searchParams.get('continueUrl');
      if (continueUrl) {
        return this.extractPasswordResetOobCode(continueUrl);
      }
      return null;
    } catch {
      return null;
    }
  },

  async requestForgotPasswordRecovery(
    loginId: string,
    confirmRecoveryEmail?: string
  ): Promise<{
    accepted: boolean;
    requiresRecoveryEmailConfirmation?: boolean;
    deliveryMode?: 'EMAIL_RESET_LINK' | 'FIREBASE_EMAIL_LINK';
    challengeId?: string;
    loginId?: string;
    confirmedRecoveryEmail?: string;
    message: string;
  }> {
    const resp = await fetch('/api/recovery/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        loginId: loginId.trim().toLowerCase(),
        ...(confirmRecoveryEmail
          ? { confirmRecoveryEmail: confirmRecoveryEmail.trim().toLowerCase() }
          : {}),
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 503 && data.code) {
        throw new BackendConfigurationError(
          String(data.code),
          String(data.error || 'Password recovery backend is not configured.'),
          Array.isArray(data.missingConfig) ? data.missingConfig : []
        );
      }
      throw new Error(data.error || 'Failed to process password recovery request.');
    }
    return data as {
      accepted: boolean;
      requiresRecoveryEmailConfirmation?: boolean;
      deliveryMode?: 'EMAIL_RESET_LINK' | 'FIREBASE_EMAIL_LINK';
      challengeId?: string;
      loginId?: string;
      confirmedRecoveryEmail?: string;
      message: string;
    };
  },

  async sendPasswordResetVerificationEmailLink(
    recoveryEmail: string,
    challengeId: string,
    loginId: string
  ): Promise<{
    sent: boolean;
    redirectOrigin: string;
    usedFallbackAuthDomain: boolean;
    previewHost: string;
  }> {
    const cleanEmail = recoveryEmail.trim().toLowerCase();
    const cleanLogin = loginId.trim().toLowerCase();
    const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
    const currentOrigin =
      typeof window !== 'undefined' ? window.location.origin : `https://${FIREBASE_AUTH_DOMAIN}`;
    const recoveryAuth = getRecoveryAuth();

    const buildContinueUrl = (originBase: string) =>
      `${originBase}/?passwordRecoveryVerify=1&challengeId=${encodeURIComponent(
        challengeId
      )}&loginId=${encodeURIComponent(cleanLogin)}&recoveryEmail=${encodeURIComponent(cleanEmail)}`;

    try {
      await sendSignInLinkToEmail(recoveryAuth, cleanEmail, {
        url: buildContinueUrl(currentOrigin),
        handleCodeInApp: true,
      });
      return {
        sent: true,
        redirectOrigin: currentOrigin,
        usedFallbackAuthDomain: false,
        previewHost: currentHost,
      };
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/unauthorized-continue-uri') {
        const fallbackOrigin = `https://${FIREBASE_AUTH_DOMAIN}`;
        await sendSignInLinkToEmail(recoveryAuth, cleanEmail, {
          url: buildContinueUrl(fallbackOrigin),
          handleCodeInApp: true,
        });
        return {
          sent: true,
          redirectOrigin: fallbackOrigin,
          usedFallbackAuthDomain: true,
          previewHost: currentHost,
        };
      }
      if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
        throw new Error(
          'Password reset link verification is currently unavailable. Please contact your system administrator.'
        );
      }
      if (code === 'auth/too-many-requests' || code === 'auth/quota-exceeded') {
        throw new Error(
          'Too many verification emails requested. Wait a few minutes before requesting another link.'
        );
      }
      throw err;
    }
  },

  async completePasswordResetWithEmailLink(params: {
    challengeId: string;
    recoveryEmail: string;
    verificationUrl: string;
    newPassword: string;
    confirmPassword: string;
  }): Promise<{ success: boolean; loginId: string }> {
    const cleanEmail = params.recoveryEmail.trim().toLowerCase();
    const cleanUrl = this.normalizeFirebaseVerificationUrl(params.verificationUrl);
    const recoveryAuth = getRecoveryAuth();

    if (!isSignInWithEmailLink(recoveryAuth, cleanUrl)) {
      throw new Error(
        'This password reset verification link is invalid or has expired. Please request a fresh recovery link.'
      );
    }

    let credUser: import('firebase/auth').User | null = null;
    let isNewShadowUser = false;

    try {
      const cred = await signInWithEmailLink(recoveryAuth, cleanEmail, cleanUrl);
      credUser = cred.user;
      isNewShadowUser = Boolean(getAdditionalUserInfo(cred)?.isNewUser);

      const confirmedEmail = (cred.user.email || '').trim().toLowerCase();
      if (!confirmedEmail || confirmedEmail !== cleanEmail) {
        throw new Error('Verified email address does not match the registered personal recovery email.');
      }

      const recoveryIdToken = await cred.user.getIdToken();
      const resp = await fetch('/api/recovery/confirm-link-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeId: params.challengeId,
          recoveryIdToken,
          newPassword: params.newPassword,
          confirmPassword: params.confirmPassword,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (resp.status === 503 && data.code) {
          throw new BackendConfigurationError(
            String(data.code),
            String(data.error || 'Password reset backend is not configured.'),
            Array.isArray(data.missingConfig) ? data.missingConfig : []
          );
        }
        throw new Error(data.error || 'Failed to update institutional password.');
      }

      return data as { success: boolean; loginId: string };
    } finally {
      if (credUser && isNewShadowUser) {
        await deleteUser(credUser).catch(() => {});
      }
      await signOut(recoveryAuth).catch(() => {});
    }
  },

  async confirmInstitutionalPasswordReset(params: {
    oobCode: string;
    newPassword: string;
    confirmPassword: string;
  }): Promise<{ success: boolean; loginId: string }> {
    const resp = await fetch('/api/recovery/confirm-reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 503 && data.code) {
        throw new BackendConfigurationError(
          String(data.code),
          String(data.error || 'Password reset backend is not configured.'),
          Array.isArray(data.missingConfig) ? data.missingConfig : []
        );
      }
      throw new Error(data.error || 'Failed to reset password.');
    }
    return data as { success: boolean; loginId: string };
  },

  clearHodSessionCaches,

  async fetchTGDirectory(forceRefresh = false): Promise<TGProfile[]> {
    if (!forceRefresh && cachedTgDirectory !== null) {
      quotaDiagnosticsService.recordMemoryHit('tgDirectory:active');
      return cachedTgDirectory;
    }
    if (!forceRefresh && inFlightTgDirectoryPromise) {
      quotaDiagnosticsService.recordDeduplicatedRequest('tgDirectory:active');
      return inFlightTgDirectoryPromise;
    }

    const startEpoch = cacheEpoch;
    const promise = firestoreCacheService
      .readThrough<TGProfile[]>({
        key: 'tgDirectory:active',
        namespace: 'tgDirectory',
        store: 'directories',
        ttlMs: CACHE_TTL_PRESETS.tgDirectory.ttlMs,
        swrMs: CACHE_TTL_PRESETS.tgDirectory.swrMs,
        forceRefresh,
        estimatedReadDocs: 1,
        fetcher: async () => {
          try {
            const q = query(collection(db, TG_DIR_COL), where('active', '==', true), limit(500));
            const snapshot = await getDocs(q);
            const list: TGProfile[] = snapshot.docs.map((d) => {
              const data = d.data() as TGDirectoryEntry & { createdAt: unknown };
              return {
                uid: data.uid || d.id,
                loginId: '',
                fullName: data.fullName,
                contactNumber: '',
                assignedBatchIds: data.assignedBatchIds || [],
                createdAt: timestampToMillis(data.createdAt),
              };
            });
            list.sort((a, b) => a.fullName.localeCompare(b.fullName));
            return list;
          } catch (error) {
            handleFirestoreError(error, OperationType.LIST, TG_DIR_COL);
          }
        },
      })
      .then((list) => {
        if (cacheEpoch === startEpoch) {
          cachedTgDirectory = list;
        }
        return list;
      })
      .finally(() => {
        if (inFlightTgDirectoryPromise === promise) {
          inFlightTgDirectoryPromise = null;
        }
      });

    if (!forceRefresh) {
      inFlightTgDirectoryPromise = promise;
    }
    return promise;
  },

  async getTGDirectoryEntry(tgUid: string): Promise<TGProfile | null> {
    const cleanUid = tgUid.trim();
    if (!cleanUid) return null;
    try {
      return await firestoreCacheService.readThrough<TGProfile | null>({
        key: `tgDirectory:entry:${cleanUid}`,
        namespace: 'tgDirectory',
        store: 'directories',
        ttlMs: CACHE_TTL_PRESETS.tgDirectory.ttlMs,
        swrMs: CACHE_TTL_PRESETS.tgDirectory.swrMs,
        estimatedReadDocs: 1,
        fetcher: async () => {
          const snap = await getDoc(doc(db, TG_DIR_COL, cleanUid));
          if (!snap.exists()) return null;
          const data = snap.data() as TGDirectoryEntry & { createdAt: unknown };
          return {
            uid: data.uid || snap.id,
            loginId: '',
            fullName: data.fullName,
            contactNumber: '',
            assignedBatchIds: data.assignedBatchIds || [],
            createdAt: timestampToMillis(data.createdAt),
          };
        },
      });
    } catch (error) {
      logFirestoreError(error, OperationType.GET, `${TG_DIR_COL}/${cleanUid}`);
      return null;
    }
  },

  async fetchHodDashboardCounts(forceRefresh = false): Promise<CachedHodCounts> {
    if (!forceRefresh && cachedHodCounts !== null) {
      quotaDiagnosticsService.recordMemoryHit('hodCounts:summary');
      return cachedHodCounts;
    }
    if (!forceRefresh && inFlightHodCountsPromise) {
      quotaDiagnosticsService.recordDeduplicatedRequest('hodCounts:summary');
      return inFlightHodCountsPromise;
    }

    const startEpoch = cacheEpoch;
    const promise = firestoreCacheService
      .readThrough<CachedHodCounts>({
        key: 'hodCounts:summary',
        namespace: 'hodCounts',
        store: 'directories',
        ttlMs: CACHE_TTL_PRESETS.hodCounts.ttlMs,
        swrMs: CACHE_TTL_PRESETS.hodCounts.swrMs,
        forceRefresh,
        estimatedReadDocs: 2,
        fetcher: async () => {
          try {
            const [studentsCountSnap, tgsCountSnap] = await Promise.all([
              getCountFromServer(query(collection(db, USERS_COL), where('role', '==', 'STUDENT'))),
              getCountFromServer(query(collection(db, TG_DIR_COL), where('active', '==', true))),
            ]);
            return {
              totalStudents: studentsCountSnap.data().count,
              totalTGs: tgsCountSnap.data().count,
            };
          } catch (error) {
            handleFirestoreError(error, OperationType.LIST, USERS_COL);
          }
        },
      })
      .then((counts) => {
        if (cacheEpoch === startEpoch) {
          cachedHodCounts = counts;
        }
        return counts;
      })
      .finally(() => {
        if (inFlightHodCountsPromise === promise) {
          inFlightHodCountsPromise = null;
        }
      });

    if (!forceRefresh) {
      inFlightHodCountsPromise = promise;
    }
    return promise;
  },

  async fetchStaleHodUsers(forceRefresh = false): Promise<UserAccount[]> {
    if (!forceRefresh && cachedStaleHodUsers !== null) {
      quotaDiagnosticsService.recordMemoryHit('staleHodUsers:list');
      return cachedStaleHodUsers;
    }
    if (!forceRefresh && inFlightStaleHodUsersPromise) {
      quotaDiagnosticsService.recordDeduplicatedRequest('staleHodUsers:list');
      return inFlightStaleHodUsersPromise;
    }

    const startEpoch = cacheEpoch;
    const promise = firestoreCacheService
      .readThrough<UserAccount[]>({
        key: 'staleHodUsers:list',
        namespace: 'hodCounts',
        store: 'directories',
        ttlMs: CACHE_TTL_PRESETS.hodCounts.ttlMs,
        swrMs: CACHE_TTL_PRESETS.hodCounts.swrMs,
        forceRefresh,
        estimatedReadDocs: 1,
        fetcher: async () => {
          try {
            const snap = await getDocs(
              query(collection(db, USERS_COL), where('role', '==', 'HOD'), limit(10))
            );
            return snap.docs
              .map((d) => mapUserDoc(d.data(), d.id))
              .filter((u) => u.loginId.toLowerCase() !== FIXED_HOD_EMAIL);
          } catch (error) {
            logFirestoreError(error, OperationType.LIST, USERS_COL);
            return [];
          }
        },
      })
      .then((list) => {
        if (cacheEpoch === startEpoch) {
          cachedStaleHodUsers = list;
        }
        return list;
      })
      .finally(() => {
        if (inFlightStaleHodUsersPromise === promise) {
          inFlightStaleHodUsersPromise = null;
        }
      });

    if (!forceRefresh) {
      inFlightStaleHodUsersPromise = promise;
    }
    return promise;
  },

  async fetchBatchStudentCountsForHOD(
    batches: AcademicBatch[],
    forceRefresh = false
  ): Promise<Map<string, number>> {
    const batchKey = batches
      .map((b) => b.id)
      .sort()
      .join(',');
    if (!forceRefresh && cachedBatchCounts !== null && cachedBatchCountsKey === batchKey) {
      quotaDiagnosticsService.recordMemoryHit(`batchCounts:${batchKey}`);
      return new Map(cachedBatchCounts);
    }

    const inFlightKey = `${batchKey}:${forceRefresh ? 'R' : 'C'}`;
    const existing = inFlightBatchCountsMap.get(inFlightKey);
    if (existing) {
      quotaDiagnosticsService.recordDeduplicatedRequest(`batchCounts:${batchKey}`);
      const resolved = await existing;
      return new Map(resolved);
    }

    const startEpoch = cacheEpoch;
    const promise = firestoreCacheService
      .readThrough<[string, number][]>({
        key: `batchCounts:${batchKey}`,
        namespace: 'hodCounts',
        store: 'directories',
        ttlMs: CACHE_TTL_PRESETS.hodCounts.ttlMs,
        swrMs: CACHE_TTL_PRESETS.hodCounts.swrMs,
        forceRefresh,
        estimatedReadDocs: Math.max(1, batches.length),
        fetcher: async () => {
          try {
            const entries: [string, number][] = [];
            await Promise.all(
              batches.map(async (b) => {
                const snap = await getCountFromServer(
                  query(collection(db, INVITES_COL), where('batchId', '==', b.id))
                );
                entries.push([b.id, snap.data().count]);
              })
            );
            return entries;
          } catch (error) {
            handleFirestoreError(error, OperationType.LIST, INVITES_COL);
          }
        },
      })
      .then((entries) => {
        const counts = new Map<string, number>(entries);
        if (cacheEpoch === startEpoch) {
          cachedBatchCounts = counts;
          cachedBatchCountsKey = batchKey;
        }
        return counts;
      })
      .finally(() => {
        if (inFlightBatchCountsMap.get(inFlightKey) === promise) {
          inFlightBatchCountsMap.delete(inFlightKey);
        }
      });

    inFlightBatchCountsMap.set(inFlightKey, promise);
    const result = await promise;
    return new Map(result);
  },

  async fetchBatchPurgeImpactForHOD(batch: AcademicBatch): Promise<{
    studentsCount: number;
    requestsCount: number;
  }> {
    try {
      const [studentsCountSnap, requestsCountSnap] = await Promise.all([
        getCountFromServer(query(collection(db, INVITES_COL), where('batchId', '==', batch.id))),
        getCountFromServer(
          query(collection(db, 'gatePassRequests'), where('academicBatch', '==', batch.name))
        ),
      ]);
      return {
        studentsCount: studentsCountSnap.data().count,
        requestsCount: requestsCountSnap.data().count,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, INVITES_COL);
    }
  },

  async fetchStudentsPageForHOD(params: {
    batchId: string;
    cursor?: QueryDocumentSnapshot<DocumentData> | SerializableQueryCursor | null;
    pageSize?: number;
    forceRefresh?: boolean;
  }): Promise<HodStudentsPageResult> {
    const pageSize = Math.min(Math.max(params.pageSize || 50, 10), 100);
    const batchId = params.batchId || 'ALL';
    const hasCursor = Boolean(params.cursor);

    if (batchId !== 'ALL') {
      if (!hasCursor && !params.forceRefresh && cachedBatchStudentsMap.has(batchId)) {
        quotaDiagnosticsService.recordMemoryHit(`students:batch:${batchId}:p1`);
        return cachedBatchStudentsMap.get(batchId)!;
      }

      if (!hasCursor && !params.forceRefresh) {
        const warmPage = await firestoreCacheService.readWarmOnly<HodStudentsPageResult>(
          'profiles',
          `students:batch:${batchId}:p1:${pageSize}:v2`
        );
        if (warmPage) {
          cachedBatchStudentsMap.set(batchId, warmPage);
          return warmPage;
        }
      }

      const inFlightKey = `${batchId}:${params.cursor?.id || 'START'}:${pageSize}:${
        params.forceRefresh ? 'R' : 'C'
      }`;
      const existing = inFlightStudentsPageMap.get(inFlightKey);
      if (existing) {
        quotaDiagnosticsService.recordDeduplicatedRequest(`students:batch:${batchId}`);
        return existing;
      }

      const startEpoch = cacheEpoch;
      let promise!: Promise<HodStudentsPageResult>;
      promise = (async () => {
        try {
          quotaDiagnosticsService.recordCacheMissAndRead(`students:batch:${batchId}`, pageSize);
          let profilesUnavailable = false;
          const cursorArg = params.cursor
            ? isLiveQuerySnapshot(params.cursor)
              ? params.cursor
              : params.cursor.id
            : null;
          const q = cursorArg !== null
            ? query(
                collection(db, INVITES_COL),
                where('batchId', '==', batchId),
                orderBy(documentId()),
                startAfter(cursorArg),
                limit(pageSize)
              )
            : query(
                collection(db, INVITES_COL),
                where('batchId', '==', batchId),
                orderBy(documentId()),
                limit(pageSize)
              );

          const invitesSnap = await getDocs(q);
          const pageInvites = invitesSnap.docs
            .map((d) => mapInviteDoc(d.data(), d.id))
            .filter((inv) => inv.role === 'STUDENT');

          const claimedUids = pageInvites
            .map((inv) => inv.claimedByUid || '')
            .filter(Boolean);

          const [userDocs, profileDocs] = await Promise.all([
            fetchDocsInChunksByIds(USERS_COL, claimedUids),
            fetchDocsInChunksByIds(STUDENT_PROFILES_COL, claimedUids).catch((err: unknown) => {
              // Do not blank the whole table if only profile documents are unreadable.
              logFirestoreError(err, OperationType.LIST, STUDENT_PROFILES_COL);
              profilesUnavailable = true;
              return [] as QueryDocumentSnapshot<DocumentData>[];
            }),
          ]);

          const pageUsers = userDocs.map((d) => mapUserDoc(d.data(), d.id));
          const pageProfiles = profileDocs.map((d) => mapStudentProfileDoc(d.data(), d.id));
          const nextCursor =
            invitesSnap.docs.length > 0 ? invitesSnap.docs[invitesSnap.docs.length - 1] : null;
          const nextSerializedCursor = toIdCursor(nextCursor);
          const hasMore = invitesSnap.docs.length === pageSize;

          const prevCached = cachedBatchStudentsMap.get(batchId);
          if (!hasCursor || params.forceRefresh || !prevCached) {
            const freshResult: HodStudentsPageResult = {
              users: pageUsers,
              invites: pageInvites,
              profiles: pageProfiles,
              cursor: nextCursor,
              serializedCursor: nextSerializedCursor,
              hasMore,
              profilesUnavailable,
            };
            if (!profilesUnavailable && cacheEpoch === startEpoch) {
              cachedBatchStudentsMap.set(batchId, freshResult);
              void firestoreCacheService.warmCache({
                key: `students:batch:${batchId}:p1:${pageSize}:v2`,
                namespace: 'students',
                store: 'profiles',
                ttlMs: CACHE_TTL_PRESETS.directoryPage.ttlMs,
                swrMs: CACHE_TTL_PRESETS.directoryPage.swrMs,
                value: freshResult,
                sanitizeForPersistence: (v) => ({
                  ...v,
                  cursor: null,
                  serializedCursor: v.serializedCursor ?? toIdCursor(v.cursor),
                }),
              });
            }
            return freshResult;
          }

          const mergedUserMap = new Map<string, UserAccount>();
          prevCached.users.forEach((u) => mergedUserMap.set(u.uid, u));
          pageUsers.forEach((u) => mergedUserMap.set(u.uid, u));

          const mergedInviteMap = new Map<string, AccountInvite>();
          prevCached.invites.forEach((inv) => mergedInviteMap.set(inv.id, inv));
          pageInvites.forEach((inv) => mergedInviteMap.set(inv.id, inv));

          const mergedProfileMap = new Map<string, StudentProfile>();
          prevCached.profiles.forEach((p) => mergedProfileMap.set(p.uid, p));
          pageProfiles.forEach((p) => mergedProfileMap.set(p.uid, p));

          const mergedResult: HodStudentsPageResult = {
            users: Array.from(mergedUserMap.values()),
            invites: Array.from(mergedInviteMap.values()),
            profiles: Array.from(mergedProfileMap.values()),
            cursor: nextCursor,
            serializedCursor: nextSerializedCursor,
            hasMore,
            profilesUnavailable: Boolean(prevCached.profilesUnavailable || profilesUnavailable),
          };
          if (!mergedResult.profilesUnavailable && cacheEpoch === startEpoch) {
            cachedBatchStudentsMap.set(batchId, mergedResult);
          }
          return mergedResult;
        } catch (error) {
          handleFirestoreError(error, OperationType.LIST, INVITES_COL);
        } finally {
          if (inFlightStudentsPageMap.get(inFlightKey) === promise) {
            inFlightStudentsPageMap.delete(inFlightKey);
          }
        }
      })();

      inFlightStudentsPageMap.set(inFlightKey, promise);
      return promise;
    }

    if (!hasCursor && !params.forceRefresh && cachedAllStudentsPage !== null) {
      quotaDiagnosticsService.recordMemoryHit('students:ALL:p1');
      return cachedAllStudentsPage;
    }

    if (!hasCursor && !params.forceRefresh) {
      const warmAll = await firestoreCacheService.readWarmOnly<HodStudentsPageResult>(
        'profiles',
        `students:ALL:p1:${pageSize}:v2`
      );
      if (warmAll) {
        cachedAllStudentsPage = warmAll;
        return warmAll;
      }
    }

    const inFlightKey = `ALL:${params.cursor?.id || 'START'}:${pageSize}:${
      params.forceRefresh ? 'R' : 'C'
    }`;
    const existing = inFlightStudentsPageMap.get(inFlightKey);
    if (existing) {
      quotaDiagnosticsService.recordDeduplicatedRequest('students:ALL');
      return existing;
    }

    const startEpoch = cacheEpoch;
    let promise!: Promise<HodStudentsPageResult>;
    promise = (async () => {
      try {
        quotaDiagnosticsService.recordCacheMissAndRead('students:ALL', pageSize);
        const cursorArg = params.cursor
          ? isLiveQuerySnapshot(params.cursor)
            ? params.cursor
            : params.cursor.id
          : null;
        const q = cursorArg !== null
          ? query(
              collection(db, USERS_COL),
              where('role', '==', 'STUDENT'),
              orderBy(documentId()),
              startAfter(cursorArg),
              limit(pageSize)
            )
          : query(
              collection(db, USERS_COL),
              where('role', '==', 'STUDENT'),
              orderBy(documentId()),
              limit(pageSize)
            );

        const usersSnap = await getDocs(q);
        const pageUsers = usersSnap.docs.map((d) => mapUserDoc(d.data(), d.id));
        const uids = pageUsers.map((u) => u.uid);
        const inviteIds = pageUsers.map((u) => u.inviteId || '').filter(Boolean);
        const uidsWithoutInviteId = pageUsers.filter((u) => !u.inviteId).map((u) => u.uid);

        let profilesUnavailable = false;
        const [profileDocs, inviteDocsById, inviteDocsByClaimed] = await Promise.all([
          fetchDocsInChunksByIds(STUDENT_PROFILES_COL, uids).catch((err: unknown) => {
            logFirestoreError(err, OperationType.LIST, STUDENT_PROFILES_COL);
            profilesUnavailable = true;
            return [] as QueryDocumentSnapshot<DocumentData>[];
          }),
          fetchDocsInChunksByIds(INVITES_COL, inviteIds),
          fetchDocsInChunksByIds(INVITES_COL, uidsWithoutInviteId, 'claimedByUid'),
        ]);

        const pageProfiles = profileDocs.map((d) => mapStudentProfileDoc(d.data(), d.id));
        const inviteMap = new Map<string, AccountInvite>();
        [...inviteDocsById, ...inviteDocsByClaimed].forEach((d) => {
          const inv = mapInviteDoc(d.data(), d.id);
          inviteMap.set(inv.id, inv);
        });
        const pageInvites = Array.from(inviteMap.values());
        const nextCursor =
          usersSnap.docs.length > 0 ? usersSnap.docs[usersSnap.docs.length - 1] : null;
        const nextSerializedCursor = toIdCursor(nextCursor);
        const hasMore = usersSnap.docs.length === pageSize;

        if (!hasCursor || params.forceRefresh || !cachedAllStudentsPage) {
          const freshResult: HodStudentsPageResult = {
            users: pageUsers,
            invites: pageInvites,
            profiles: pageProfiles,
            cursor: nextCursor,
            serializedCursor: nextSerializedCursor,
            hasMore,
            profilesUnavailable,
          };
          if (!profilesUnavailable && cacheEpoch === startEpoch) {
            cachedAllStudentsPage = freshResult;
            void firestoreCacheService.warmCache({
              key: `students:ALL:p1:${pageSize}:v2`,
              namespace: 'students',
              store: 'profiles',
              ttlMs: CACHE_TTL_PRESETS.directoryPage.ttlMs,
              swrMs: CACHE_TTL_PRESETS.directoryPage.swrMs,
              value: freshResult,
              sanitizeForPersistence: (v) => ({
                ...v,
                cursor: null,
                serializedCursor: v.serializedCursor ?? toIdCursor(v.cursor),
              }),
            });
          }
          return freshResult;
        }

        const mergedUserMap = new Map<string, UserAccount>();
        cachedAllStudentsPage.users.forEach((u) => mergedUserMap.set(u.uid, u));
        pageUsers.forEach((u) => mergedUserMap.set(u.uid, u));

        const mergedInviteMap = new Map<string, AccountInvite>();
        cachedAllStudentsPage.invites.forEach((inv) => mergedInviteMap.set(inv.id, inv));
        pageInvites.forEach((inv) => mergedInviteMap.set(inv.id, inv));

        const mergedProfileMap = new Map<string, StudentProfile>();
        cachedAllStudentsPage.profiles.forEach((p) => mergedProfileMap.set(p.uid, p));
        pageProfiles.forEach((p) => mergedProfileMap.set(p.uid, p));

        const mergedResult: HodStudentsPageResult = {
          users: Array.from(mergedUserMap.values()),
          invites: Array.from(mergedInviteMap.values()),
          profiles: Array.from(mergedProfileMap.values()),
          cursor: nextCursor,
          serializedCursor: nextSerializedCursor,
          hasMore,
          profilesUnavailable: Boolean(
            cachedAllStudentsPage.profilesUnavailable || profilesUnavailable
          ),
        };
        if (!mergedResult.profilesUnavailable && cacheEpoch === startEpoch) {
          cachedAllStudentsPage = mergedResult;
        }
        return mergedResult;
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, USERS_COL);
      } finally {
        if (inFlightStudentsPageMap.get(inFlightKey) === promise) {
          inFlightStudentsPageMap.delete(inFlightKey);
        }
      }
    })();

    inFlightStudentsPageMap.set(inFlightKey, promise);
    return promise;
  },

  /**
   * Full-roster search for the HOD Students view. The minimal roster projection is persisted in
   * IndexedDB (30m fresh / 12h SWR), matched in memory (name / login ID / branch / batch, "contains"),
   * then only the matching students' user + profile docs are fetched (max `maxResults`, default 20).
   */
  async searchStudentsForHOD(params: {
    term: string;
    batchId?: string;
    maxResults?: number;
    forceRefresh?: boolean;
  }): Promise<HodStudentsPageResult> {
    const q = params.term.trim().toLowerCase();
    const maxResults = Math.min(Math.max(params.maxResults || 20, 10), 60);
    const empty: HodStudentsPageResult = {
      users: [],
      invites: [],
      profiles: [],
      cursor: null,
      serializedCursor: null,
      hasMore: false,
    };
    if (q.length < 3) return empty;

    const wantedBatch = params.batchId && params.batchId !== 'ALL' ? params.batchId : '';
    const cacheKey = `${wantedBatch || 'ALL'}:${q}:${maxResults}`;
    if (!params.forceRefresh && cachedStudentSearchResults.has(cacheKey)) {
      quotaDiagnosticsService.recordMemoryHit(`students:search:${cacheKey}`);
      return cachedStudentSearchResults.get(cacheKey)!;
    }

    const inFlightKey = `${cacheKey}:${params.forceRefresh ? 'R' : 'C'}`;
    const existing = inFlightStudentSearchMap.get(inFlightKey);
    if (existing) {
      quotaDiagnosticsService.recordDeduplicatedRequest(`students:search:${cacheKey}`);
      return existing;
    }

    const startEpoch = cacheEpoch;
    let promise!: Promise<HodStudentsPageResult>;
    promise = (async () => {
      try {
        const rosterProjections = await firestoreCacheService.readThrough<StudentRosterProjection[]>({
          key: 'students:roster:invites:v1',
          namespace: 'students',
          store: 'directories',
          ttlMs: 30 * 60 * 1000,
          swrMs: 12 * 60 * 60 * 1000,
          forceRefresh: Boolean(params.forceRefresh),
          resolveEstimatedReadDocs: (list) => Math.max(1, list.length),
          fetcher: async () => {
            const snap = await getDocs(
              query(collection(db, INVITES_COL), where('role', '==', 'STUDENT'))
            );
            return snap.docs.map((d) =>
              toStudentRosterProjection(mapInviteDoc(d.data(), d.id))
            );
          },
          onBackgroundRefresh: () => {
            if (cacheEpoch === startEpoch) {
              cachedStudentSearchResults.clear();
            }
          },
        });
        const allInvites: AccountInvite[] = rosterProjections.map(rosterProjectionToInvite);

        const matches = allInvites
          .filter((inv) => {
            if (wantedBatch && inv.batchId !== wantedBatch) return false;
            return (
              (inv.displayName || '').toLowerCase().includes(q) ||
              (inv.loginId || '').toLowerCase().includes(q) ||
              (inv.branch || '').toLowerCase().includes(q) ||
              (inv.batchName || '').toLowerCase().includes(q)
            );
          })
          .slice(0, maxResults);

        const uids = matches.map((inv) => inv.claimedByUid || '').filter(Boolean);
        const [userDocs, profileDocs] = await Promise.all([
          fetchDocsInChunksByIds(USERS_COL, uids),
          fetchDocsInChunksByIds(STUDENT_PROFILES_COL, uids).catch((err: unknown) => {
            logFirestoreError(err, OperationType.LIST, STUDENT_PROFILES_COL);
            return [] as QueryDocumentSnapshot<DocumentData>[];
          }),
        ]);

        const result: HodStudentsPageResult = {
          users: userDocs.map((d) => mapUserDoc(d.data(), d.id)),
          invites: matches,
          profiles: profileDocs.map((d) => mapStudentProfileDoc(d.data(), d.id)),
          cursor: null,
          serializedCursor: null,
          hasMore: false,
        };
        if (cacheEpoch === startEpoch) {
          cachedStudentSearchResults.set(cacheKey, result);
        }
        return result;
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, INVITES_COL);
      } finally {
        if (inFlightStudentSearchMap.get(inFlightKey) === promise) {
          inFlightStudentSearchMap.delete(inFlightKey);
        }
      }
    })();

    inFlightStudentSearchMap.set(inFlightKey, promise);
    return promise;
  },

  async fetchTGsPageForHOD(params?: {
    cursor?: QueryDocumentSnapshot<DocumentData> | SerializableQueryCursor | null;
    pageSize?: number;
    forceRefresh?: boolean;
  }): Promise<HodTgsPageResult> {
    const pageSize = Math.min(Math.max(params?.pageSize || 50, 10), 100);
    const hasCursor = Boolean(params?.cursor);
    if (!hasCursor && !params?.forceRefresh && cachedTgsPage !== null) {
      quotaDiagnosticsService.recordMemoryHit('tgs:p1');
      return cachedTgsPage;
    }

    if (!hasCursor && !params?.forceRefresh) {
      const warmPage = await firestoreCacheService.readWarmOnly<HodTgsPageResult>(
        'profiles',
        `tgs:p1:${pageSize}:v2`
      );
      if (warmPage) {
        cachedTgsPage = warmPage;
        return warmPage;
      }
    }

    const inFlightKey = `${params?.cursor?.id || 'START'}:${pageSize}:${
      params?.forceRefresh ? 'R' : 'C'
    }`;
    const existing = inFlightTgsPageMap.get(inFlightKey);
    if (existing) {
      quotaDiagnosticsService.recordDeduplicatedRequest('tgs:page');
      return existing;
    }

    const startEpoch = cacheEpoch;
    let promise!: Promise<HodTgsPageResult>;
    promise = (async () => {
      try {
        quotaDiagnosticsService.recordCacheMissAndRead('tgs:page', pageSize);
        const cursorArg = params?.cursor
          ? isLiveQuerySnapshot(params.cursor)
            ? params.cursor
            : params.cursor.id
          : null;
        const q = cursorArg !== null
          ? query(
              collection(db, USERS_COL),
              where('role', '==', 'TG'),
              orderBy(documentId()),
              startAfter(cursorArg),
              limit(pageSize)
            )
          : query(
              collection(db, USERS_COL),
              where('role', '==', 'TG'),
              orderBy(documentId()),
              limit(pageSize)
            );

        const usersSnap = await getDocs(q);
        const pageUsers = usersSnap.docs.map((d) => mapUserDoc(d.data(), d.id));
        const profileDocs = await fetchDocsInChunksByIds(
          TG_PROFILES_COL,
          pageUsers.map((u) => u.uid)
        );
        const pageProfiles = profileDocs.map((d) => mapTgProfileDoc(d.data(), d.id));
        const nextCursor =
          usersSnap.docs.length > 0 ? usersSnap.docs[usersSnap.docs.length - 1] : null;
        const nextSerializedCursor = toIdCursor(nextCursor);
        const hasMore = usersSnap.docs.length === pageSize;

        if (!hasCursor || params?.forceRefresh || !cachedTgsPage) {
          const freshResult: HodTgsPageResult = {
            users: pageUsers,
            profiles: pageProfiles,
            cursor: nextCursor,
            serializedCursor: nextSerializedCursor,
            hasMore,
          };
          if (cacheEpoch === startEpoch) {
            cachedTgsPage = freshResult;
            void firestoreCacheService.warmCache({
              key: `tgs:p1:${pageSize}:v2`,
              namespace: 'tgs',
              store: 'profiles',
              ttlMs: CACHE_TTL_PRESETS.directoryPage.ttlMs,
              swrMs: CACHE_TTL_PRESETS.directoryPage.swrMs,
              value: freshResult,
              sanitizeForPersistence: (v) => ({
                ...v,
                cursor: null,
                serializedCursor: v.serializedCursor ?? toIdCursor(v.cursor),
              }),
            });
          }
          return freshResult;
        }

        const mergedUsers = new Map<string, UserAccount>();
        cachedTgsPage.users.forEach((u) => mergedUsers.set(u.uid, u));
        pageUsers.forEach((u) => mergedUsers.set(u.uid, u));

        const mergedProfiles = new Map<string, TGProfile>();
        cachedTgsPage.profiles.forEach((p) => mergedProfiles.set(p.uid, p));
        pageProfiles.forEach((p) => mergedProfiles.set(p.uid, p));

        const mergedResult: HodTgsPageResult = {
          users: Array.from(mergedUsers.values()),
          profiles: Array.from(mergedProfiles.values()),
          cursor: nextCursor,
          serializedCursor: nextSerializedCursor,
          hasMore,
        };
        if (cacheEpoch === startEpoch) {
          cachedTgsPage = mergedResult;
        }
        return mergedResult;
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, USERS_COL);
      } finally {
        if (inFlightTgsPageMap.get(inFlightKey) === promise) {
          inFlightTgsPageMap.delete(inFlightKey);
        }
      }
    })();

    inFlightTgsPageMap.set(inFlightKey, promise);
    return promise;
  },

  async fetchGuardsPageForHOD(params?: {
    cursor?: QueryDocumentSnapshot<DocumentData> | SerializableQueryCursor | null;
    pageSize?: number;
    forceRefresh?: boolean;
  }): Promise<HodGuardsPageResult> {
    const pageSize = Math.min(Math.max(params?.pageSize || 50, 10), 100);
    const hasCursor = Boolean(params?.cursor);
    if (!hasCursor && !params?.forceRefresh && cachedGuardsPage !== null) {
      quotaDiagnosticsService.recordMemoryHit('guards:p1');
      return cachedGuardsPage;
    }

    if (!hasCursor && !params?.forceRefresh) {
      const warmPage = await firestoreCacheService.readWarmOnly<HodGuardsPageResult>(
        'profiles',
        `guards:p1:${pageSize}:v2`
      );
      if (warmPage) {
        cachedGuardsPage = warmPage;
        return warmPage;
      }
    }

    const inFlightKey = `${params?.cursor?.id || 'START'}:${pageSize}:${
      params?.forceRefresh ? 'R' : 'C'
    }`;
    const existing = inFlightGuardsPageMap.get(inFlightKey);
    if (existing) {
      quotaDiagnosticsService.recordDeduplicatedRequest('guards:page');
      return existing;
    }

    const startEpoch = cacheEpoch;
    let promise!: Promise<HodGuardsPageResult>;
    promise = (async () => {
      try {
        quotaDiagnosticsService.recordCacheMissAndRead('guards:page', pageSize);
        const cursorArg = params?.cursor
          ? isLiveQuerySnapshot(params.cursor)
            ? params.cursor
            : params.cursor.id
          : null;
        const q = cursorArg !== null
          ? query(
              collection(db, USERS_COL),
              where('role', '==', 'GUARD'),
              orderBy(documentId()),
              startAfter(cursorArg),
              limit(pageSize)
            )
          : query(
              collection(db, USERS_COL),
              where('role', '==', 'GUARD'),
              orderBy(documentId()),
              limit(pageSize)
            );

        const snap = await getDocs(q);
        const pageGuards = snap.docs.map((d) => mapUserDoc(d.data(), d.id));
        const nextCursor = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
        const nextSerializedCursor = toIdCursor(nextCursor);
        const hasMore = snap.docs.length === pageSize;

        if (!hasCursor || params?.forceRefresh || !cachedGuardsPage) {
          const freshResult: HodGuardsPageResult = {
            guards: pageGuards,
            cursor: nextCursor,
            serializedCursor: nextSerializedCursor,
            hasMore,
          };
          if (cacheEpoch === startEpoch) {
            cachedGuardsPage = freshResult;
            void firestoreCacheService.warmCache({
              key: `guards:p1:${pageSize}:v2`,
              namespace: 'guards',
              store: 'profiles',
              ttlMs: CACHE_TTL_PRESETS.directoryPage.ttlMs,
              swrMs: CACHE_TTL_PRESETS.directoryPage.swrMs,
              value: freshResult,
              sanitizeForPersistence: (v) => ({
                ...v,
                cursor: null,
                serializedCursor: v.serializedCursor ?? toIdCursor(v.cursor),
              }),
            });
          }
          return freshResult;
        }

        const merged = new Map<string, UserAccount>();
        cachedGuardsPage.guards.forEach((g) => merged.set(g.uid, g));
        pageGuards.forEach((g) => merged.set(g.uid, g));

        const mergedResult: HodGuardsPageResult = {
          guards: Array.from(merged.values()),
          cursor: nextCursor,
          serializedCursor: nextSerializedCursor,
          hasMore,
        };
        if (cacheEpoch === startEpoch) {
          cachedGuardsPage = mergedResult;
        }
        return mergedResult;
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, USERS_COL);
      } finally {
        if (inFlightGuardsPageMap.get(inFlightKey) === promise) {
          inFlightGuardsPageMap.delete(inFlightKey);
        }
      }
    })();

    inFlightGuardsPageMap.set(inFlightKey, promise);
    return promise;
  },

  async getMyStudentInvite(loginId: string): Promise<{ branch?: string; batchId?: string } | null> {
    const cleanLogin = loginId.trim().toLowerCase();
    try {
      return await requestDeduplicationService.runDeduplicated(
        `studentInvite:${cleanLogin}`,
        async () => {
          const q = query(
            collection(db, INVITES_COL),
            where('loginId', '==', cleanLogin),
            limit(1)
          );
          const snap = await getDocs(q);
          if (snap.empty) return null;
          const d = snap.docs[0].data();
          return {
            branch: typeof d.branch === 'string' ? d.branch : undefined,
            batchId: typeof d.batchId === 'string' ? d.batchId : undefined,
          };
        }
      );
    } catch {
      return null;
    }
  },

  async getWarmStudentsForTG(tgUid: string): Promise<StudentProfile[]> {
    if (!tgUid) return [];
    const warmList = await firestoreCacheService.readWarmOnly<StudentProfile[]>(
      'profiles',
      `studentProfiles:tg:${tgUid}`
    );
    return Array.isArray(warmList) ? warmList : [];
  },

  async fetchTgAssignedStudentCount(tgUid: string, forceRefresh = false): Promise<number> {
    const cleanUid = tgUid.trim();
    if (!cleanUid) return 0;

    return firestoreCacheService.readThrough<number>({
      key: `tgStudentCount:${cleanUid}`,
      namespace: 'studentProfiles',
      store: 'directories',
      uidScope: cleanUid,
      ttlMs: 10 * 60 * 1000,
      swrMs: 12 * 60 * 60 * 1000,
      forceRefresh,
      estimatedReadDocs: 1,
      fetcher: async () => {
        try {
          const snap = await getCountFromServer(
            query(collection(db, STUDENT_PROFILES_COL), where('assignedTgUid', '==', cleanUid))
          );
          return snap.data().count;
        } catch (error) {
          handleFirestoreError(error, OperationType.LIST, STUDENT_PROFILES_COL);
        }
      },
    });
  },

  subscribeStudentsForTG(
    tgUid: string,
    callback: (students: StudentProfile[]) => void,
    onSyncMeta?: (meta: StreamSyncMetadata) => void,
    options?: { gracePeriodMs?: number }
  ): Unsubscribe {
    const streamKey = `tgStudents:${tgUid}`;
    const cacheKey = `studentProfiles:tg:${tgUid}`;
    let active = true;
    let receivedLive = false;

    const unsub = listenerManager.subscribe<StudentProfile[]>(
      streamKey,
      (emit, emitError) => {
        const q = query(
          collection(db, STUDENT_PROFILES_COL),
          where('assignedTgUid', '==', tgUid),
          limit(500)
        );
        const unsubSnap = onSnapshot(
          q,
          (snapshot) => {
            const list: StudentProfile[] = snapshot.docs.map((docSnap) =>
              mapStudentProfileDoc(docSnap.data(), docSnap.id)
            );
            const fromCache = Boolean(snapshot.metadata.fromCache);
            const signature = `${list.length}:${list
              .map((s) => `${s.uid}@${s.updatedAt || 0}@${s.photoVersionId || ''}`)
              .join('|')}`;
            firestoreCacheService.scheduleWarmCache({
              key: cacheKey,
              namespace: 'studentProfiles',
              store: 'profiles',
              uidScope: tgUid,
              ttlMs: CACHE_TTL_PRESETS.profile.ttlMs,
              swrMs: CACHE_TTL_PRESETS.profile.swrMs,
              value: list,
              signature,
              fromCache,
            });
            emit(list, {
              fromCache,
              hasPendingWrites: Boolean(snapshot.metadata.hasPendingWrites),
            });
          },
          (error) => {
            logFirestoreError(error, OperationType.LIST, STUDENT_PROFILES_COL);
            emitError(error);
          }
        );

        return () => {
          firestoreCacheService.cancelScheduledWarmCache(cacheKey);
          unsubSnap();
        };
      },
      (students, meta) => {
        receivedLive = true;
        callback(students);
        onSyncMeta?.(meta);
      },
      { onSyncMeta, gracePeriodMs: options?.gracePeriodMs }
    );

    void firestoreCacheService
      .readWarmOnly<StudentProfile[]>('profiles', cacheKey)
      .then((warmList) => {
        if (!active || receivedLive || !warmList) return;
        callback(warmList);
      });

    return () => {
      active = false;
      unsub();
    };
  },

  async fetchStudentProfilesPage(params: {
    pageSize?: number;
    cursor?: QueryDocumentSnapshot<DocumentData> | SerializableQueryCursor | null;
    assignedTgUid?: string;
  }): Promise<{
    profiles: StudentProfile[];
    nextCursor: QueryDocumentSnapshot<DocumentData> | null;
    serializedCursor: SerializableQueryCursor | null;
    hasMore: boolean;
  }> {
    const pageSize = Math.min(Math.max(params.pageSize || 50, 10), 200);
    const colRef = collection(db, STUDENT_PROFILES_COL);
    const constraints = params.assignedTgUid
      ? [where('assignedTgUid', '==', params.assignedTgUid), orderBy('fullName', 'asc')]
      : [orderBy('fullName', 'asc')];

    let cursorConstraint: ReturnType<typeof startAfter> | null = null;
    if (params.cursor) {
      if (isLiveQuerySnapshot(params.cursor)) {
        cursorConstraint = startAfter(params.cursor);
      } else {
        const cursorSnap = await getDoc(doc(db, STUDENT_PROFILES_COL, params.cursor.id));
        if (cursorSnap.exists()) {
          cursorConstraint = startAfter(cursorSnap);
        } else if (typeof params.cursor.orderValueStr === 'string') {
          cursorConstraint = startAfter(params.cursor.orderValueStr);
        }
      }
    }

    const q = cursorConstraint
      ? query(colRef, ...constraints, cursorConstraint, limit(pageSize))
      : query(colRef, ...constraints, limit(pageSize));

    try {
      const snap = await getDocs(q);
      const profiles = snap.docs.map((docSnap) => mapStudentProfileDoc(docSnap.data(), docSnap.id));
      const nextCursor = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
      const serializedCursor: SerializableQueryCursor | null = nextCursor
        ? {
            id: nextCursor.id,
            orderField: 'fullName',
            orderValueStr:
              typeof nextCursor.data()?.fullName === 'string'
                ? nextCursor.data().fullName
                : undefined,
          }
        : null;
      return {
        profiles,
        nextCursor,
        serializedCursor,
        hasMore: snap.docs.length === pageSize,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, STUDENT_PROFILES_COL);
    }
  },

  async getExistingProvisionedLookup(forceRefresh = false): Promise<ProvisionedLookupResult> {
    if (
      !forceRefresh &&
      cachedProvisionedLookup !== null &&
      Date.now() - cachedProvisionedLookupAt < PROVISIONED_LOOKUP_TTL_MS
    ) {
      return cloneProvisionedLookup(cachedProvisionedLookup);
    }

    if (!forceRefresh && inFlightProvisionedLookupPromise) {
      const resolved = await inFlightProvisionedLookupPromise;
      return cloneProvisionedLookup(resolved);
    }

    const startEpoch = cacheEpoch;
    let promise!: Promise<ProvisionedLookupResult>;
    promise = (async () => {
      const loginIds = new Set<string>();
      const studentKeys = new Set<string>();
      const tgNames = new Set<string>();

      try {
        const [usersSnap, invitesSnap] = await Promise.all([
          getDocs(query(collection(db, USERS_COL), where('role', 'in', ['HOD', 'TG', 'STUDENT']))),
          getDocs(query(collection(db, INVITES_COL), where('status', 'in', ['PENDING', 'CLAIMED']))),
        ]);

        usersSnap.docs.forEach((d) => {
          const u = d.data();
          if (typeof u.loginId === 'string') loginIds.add(u.loginId.toLowerCase());
          if (u.role === 'TG' && typeof u.displayName === 'string') {
            tgNames.add(u.displayName.trim().toLowerCase().replace(/\s+/g, ' '));
          }
        });

        invitesSnap.docs.forEach((d) => {
          const inv = d.data();
          if (typeof inv.loginId === 'string') loginIds.add(inv.loginId.toLowerCase());
          if (inv.role === 'STUDENT' && inv.displayName && inv.branch && inv.batchName) {
            const key = `${String(inv.displayName).trim().toLowerCase().replace(/\s+/g, ' ')}|${String(inv.branch).trim().toLowerCase().replace(/\s+/g, ' ')}|${String(inv.batchName).trim().toLowerCase().replace(/\s+/g, ' ')}`;
            studentKeys.add(key);
          }
          if (inv.role === 'TG' && inv.displayName) {
            tgNames.add(String(inv.displayName).trim().toLowerCase().replace(/\s+/g, ' '));
          }
        });

        const fresh: ProvisionedLookupResult = { loginIds, studentKeys, tgNames };
        if (cacheEpoch === startEpoch) {
          cachedProvisionedLookup = fresh;
          cachedProvisionedLookupAt = Date.now();
        }
        return fresh;
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, INVITES_COL);
      } finally {
        if (inFlightProvisionedLookupPromise === promise) {
          inFlightProvisionedLookupPromise = null;
        }
      }
    })();

    if (!forceRefresh) {
      inFlightProvisionedLookupPromise = promise;
    }
    const result = await promise;
    return cloneProvisionedLookup(result);
  },

  async provisionRosterAccounts(params: {
    hodUid: string;
    hodName: string;
    role: 'STUDENT' | 'TG';
    studentRows?: ImportedStudentRow[];
    tgRows?: ImportedTGRow[];
    selectedBatch?: AcademicBatch;
    onProgress?: (progress: ProvisionProgress) => void;
    resumeJob?: ProvisioningBufferJob;
    useIndexedDbBuffer?: boolean;
  }): Promise<{
    credentials: ProvisionedCredentialRecord[];
    failed: FailedProvisionRecord[];
    authDisabledError?: string;
    partialRateLimitError?: string;
  }> {
    await requireActiveHodSession();

    const CHUNK_SIZE = 35;
    const shouldPersistBuffer = params.useIndexedDbBuffer !== false;

    const initialStudentRows = params.resumeJob
      ? params.resumeJob.remainingStudentRows
      : (params.studentRows || []).filter((r) => r.isValid);
    const initialTgRows = params.resumeJob
      ? params.resumeJob.remainingTgRows
      : (params.tgRows || []).filter((r) => r.isValid);

    const credentials: ProvisionedCredentialRecord[] = params.resumeJob
      ? [...params.resumeJob.credentials]
      : [];
    const failed: FailedProvisionRecord[] = params.resumeJob
      ? [...params.resumeJob.failed]
      : [];

    const totalRemaining =
      params.role === 'STUDENT' ? initialStudentRows.length : initialTgRows.length;
    const totalValidRows = params.resumeJob
      ? params.resumeJob.totalValidRows
      : totalRemaining;
    const jobCreatedAt = params.resumeJob ? params.resumeJob.createdAt : Date.now();
    const totalChunks = Math.max(1, Math.ceil(totalRemaining / CHUNK_SIZE));

    const persistCheckpoint = async (
      remStudents: ImportedStudentRow[],
      remTgs: ImportedTGRow[],
      status: ProvisioningBufferJob['status'],
      lastError?: string
    ) => {
      if (!shouldPersistBuffer) return;
      await saveProvisioningJob({
        key: `prov_${params.hodUid}_${params.role}`,
        hodUid: params.hodUid,
        role: params.role,
        batchId: params.selectedBatch?.id || params.resumeJob?.batchId,
        batchName: params.selectedBatch?.name || params.resumeJob?.batchName,
        totalValidRows,
        processedCount: credentials.length + failed.length,
        remainingStudentRows: remStudents,
        remainingTgRows: remTgs,
        credentials,
        failed,
        status,
        exported: false,
        lastError,
        createdAt: jobCreatedAt,
        updatedAt: Date.now(),
      });
    };

    if (totalRemaining === 0) {
      await persistCheckpoint([], [], 'COMPLETED');
      return { credentials, failed };
    }

    // ── Phase 1: Chunked Server Admin SDK Provisioning ─────────────────────
    let remainingStudents = [...initialStudentRows];
    let remainingTgs = [...initialTgRows];
    let fallbackToClient = false;

    const postChunkWithRetry = async (
      payload: Record<string, unknown>
    ): Promise<{
      ok: boolean;
      adminSdkConfigured?: boolean;
      credentials?: ProvisionedCredentialRecord[];
      failed?: FailedProvisionRecord[];
      error?: string;
    }> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const idToken = await auth.currentUser!.getIdToken();
          const resp = await fetch('/api/recovery/provision-roster-chunk', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify(payload),
          });
          const data = (await resp.json().catch(() => ({}))) as {
            ok?: boolean;
            adminSdkConfigured?: boolean;
            credentials?: ProvisionedCredentialRecord[];
            failed?: FailedProvisionRecord[];
            error?: string;
          };

          if (resp.status >= 500 && attempt < 2) {
            await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
            continue;
          }

          if (!resp.ok) {
            if (resp.status === 404 || resp.status === 503) {
              return { ok: false, adminSdkConfigured: false, error: data.error };
            }
            throw new Error(String(data.error || 'Server roster chunk provisioning failed.'));
          }

          return {
            ok: Boolean(data.ok),
            adminSdkConfigured: data.adminSdkConfigured,
            credentials: data.credentials,
            failed: data.failed,
            error: data.error,
          };
        } catch (err) {
          lastErr = err;
          if (err instanceof Error && !err.message.includes('Failed to fetch') && !err.message.includes('NetworkError')) {
            throw err;
          }
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
            continue;
          }
        }
      }
      if (lastErr instanceof Error && lastErr.message.includes('Failed to fetch')) {
        return { ok: false, adminSdkConfigured: false };
      }
      throw lastErr instanceof Error ? lastErr : new Error('Network error during roster chunk upload.');
    };

    try {
      let chunkIdx = 0;
      while (
        (params.role === 'STUDENT' ? remainingStudents.length : remainingTgs.length) > 0
      ) {
        chunkIdx += 1;
        const activeSlice =
          params.role === 'STUDENT'
            ? remainingStudents.slice(0, CHUNK_SIZE)
            : remainingTgs.slice(0, CHUNK_SIZE);
        const isLastSlice =
          params.role === 'STUDENT'
            ? remainingStudents.length <= CHUNK_SIZE
            : remainingTgs.length <= CHUNK_SIZE;

        params.onProgress?.({
          processed: credentials.length + failed.length,
          total: totalValidRows,
          succeeded: credentials.length,
          failed: failed.length,
          mode: 'SERVER_ADMIN',
          currentChunk: chunkIdx,
          totalChunks,
        });

        const serverRes = await postChunkWithRetry({
          role: params.role,
          ...(params.hodName?.trim() ? { hodName: params.hodName.trim() } : {}),
          ...(params.selectedBatch
            ? { batch: { id: params.selectedBatch.id, name: params.selectedBatch.name } }
            : {}),
          rows: activeSlice.map((r) =>
            params.role === 'STUDENT'
              ? {
                  rowNumber: r.rowNumber,
                  fullName: r.fullName,
                  branch: (r as ImportedStudentRow).branch,
                  batchName:
                    params.selectedBatch?.name || (r as ImportedStudentRow).batchName,
                  loginId: r.loginId,
                  temporaryPassword: r.temporaryPassword,
                }
              : {
                  rowNumber: r.rowNumber,
                  fullName: r.fullName,
                  loginId: r.loginId,
                  temporaryPassword: r.temporaryPassword,
                }
          ),
          isFinalChunk: isLastSlice,
          cumulativeSucceeded: credentials.length,
          cumulativeFailed: failed.length,
        });

        if (serverRes.adminSdkConfigured === false) {
          fallbackToClient = true;
          break;
        }

        if (Array.isArray(serverRes.credentials)) {
          credentials.push(...serverRes.credentials);
        }
        if (Array.isArray(serverRes.failed)) {
          failed.push(...serverRes.failed);
        }

        if (params.role === 'STUDENT') {
          remainingStudents = remainingStudents.slice(activeSlice.length);
        } else {
          remainingTgs = remainingTgs.slice(activeSlice.length);
        }

        const doneNow =
          (params.role === 'STUDENT' ? remainingStudents.length : remainingTgs.length) === 0;
        await persistCheckpoint(
          remainingStudents,
          remainingTgs,
          doneNow ? 'COMPLETED' : 'IN_PROGRESS'
        );

        params.onProgress?.({
          processed: credentials.length + failed.length,
          total: totalValidRows,
          succeeded: credentials.length,
          failed: failed.length,
          mode: 'SERVER_ADMIN',
          currentChunk: chunkIdx,
          totalChunks,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Server chunk provisioning failed.';
      await persistCheckpoint(remainingStudents, remainingTgs, 'PARTIAL', msg);
      throw err;
    }

    if (!fallbackToClient) {
      clearHodSessionCaches();
      return { credentials, failed };
    }

    // ── Phase 2: Paced Client-Side Fallback with IndexedDB Checkpoints ─────
    const secondaryAuth = getProvisioningAuth();
    const reservedClientLoginIds = new Set<string>(
      [...remainingStudents, ...remainingTgs].map((item) => item.loginId.trim().toLowerCase())
    );

    const createAuthWithCollisionRetry = async (
      initialLoginId: string,
      fullName: string,
      password: string,
      role: 'STUDENT' | 'TG'
    ): Promise<{ uid: string; finalLoginId: string }> => {
      let candidate = initialLoginId.trim().toLowerCase();
      reservedClientLoginIds.add(candidate);
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          const created = await createUserWithEmailAndPassword(
            secondaryAuth,
            candidate,
            password
          );
          const uid = created.user.uid;
          await signOut(secondaryAuth);
          return { uid, finalLoginId: candidate };
        } catch (err: unknown) {
          const code = (err as { code?: string })?.code || '';
          if (code === 'auth/email-already-in-use' && attempt < 5) {
            do {
              candidate = (
                role === 'STUDENT'
                  ? generateStudentLoginId(fullName)
                  : generateTGLoginId(fullName)
              ).toLowerCase();
            } while (reservedClientLoginIds.has(candidate));
            reservedClientLoginIds.add(candidate);
            continue;
          }
          throw err;
        }
      }
      throw new Error('Failed to allocate unique institutional login ID.');
    };

    const clientTotalChunks = Math.max(
      1,
      Math.ceil(
        (params.role === 'STUDENT' ? remainingStudents.length : remainingTgs.length) /
          CHUNK_SIZE
      )
    );
    let clientChunkIdx = 0;

    while ((params.role === 'STUDENT' ? remainingStudents.length : remainingTgs.length) > 0) {
      clientChunkIdx += 1;
      const chunkSlice =
        params.role === 'STUDENT'
          ? remainingStudents.slice(0, CHUNK_SIZE)
          : remainingTgs.slice(0, CHUNK_SIZE);

      let batch = writeBatch(db);
      let opCount = 0;
      let chunkRateLimited = false;
      let processedInSlice = 0;

      for (const r of chunkSlice) {
        try {
          const { uid, finalLoginId } = await createAuthWithCollisionRetry(
            r.loginId,
            r.fullName,
            r.temporaryPassword,
            params.role
          );

          const inviteId = makeSafeDocId('inv', finalLoginId);

          if (params.role === 'STUDENT') {
            const sr = r as ImportedStudentRow;
            batch.set(doc(db, INVITES_COL, inviteId), {
              id: inviteId,
              loginId: finalLoginId,
              displayName: sr.fullName.slice(0, 100),
              role: 'STUDENT',
              branch: sr.branch.slice(0, 100),
              batchId: params.selectedBatch?.id || 'batch_2025_29',
              batchName: params.selectedBatch?.name || sr.batchName,
              status: 'CLAIMED',
              claimedByUid: uid,
              createdBy: params.hodUid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            batch.set(doc(db, USERS_COL, uid), {
              uid,
              loginId: finalLoginId,
              role: 'STUDENT',
              displayName: sr.fullName.slice(0, 100),
              accountStatus: 'ACTIVE',
              profileCompleted: false,
              mustChangePassword: true,
              recoveryEmail: '',
              recoveryEmailVerified: false,
              inviteId,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            opCount += 2;
            credentials.push({
              fullName: sr.fullName,
              loginId: finalLoginId,
              temporaryPassword: sr.temporaryPassword,
              role: 'Student',
              branch: sr.branch,
              batchName: params.selectedBatch?.name || sr.batchName,
              branchOrScope: `${sr.branch} (${params.selectedBatch?.name || sr.batchName})`,
            });
          } else {
            const assignedBatchIds = [params.selectedBatch?.id || 'batch_2025_29'];
            batch.set(doc(db, INVITES_COL, inviteId), {
              id: inviteId,
              loginId: finalLoginId,
              displayName: r.fullName.slice(0, 100),
              role: 'TG',
              assignedBatchIds,
              status: 'CLAIMED',
              claimedByUid: uid,
              createdBy: params.hodUid,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            batch.set(doc(db, USERS_COL, uid), {
              uid,
              loginId: finalLoginId,
              role: 'TG',
              displayName: r.fullName.slice(0, 100),
              accountStatus: 'ACTIVE',
              profileCompleted: false,
              mustChangePassword: true,
              recoveryEmail: '',
              recoveryEmailVerified: false,
              inviteId,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            batch.set(doc(db, TG_DIR_COL, uid), {
              uid,
              fullName: r.fullName.slice(0, 100),
              department: 'First Year Engineering',
              assignedBatchIds,
              active: true,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            batch.set(doc(db, TG_PROFILES_COL, uid), {
              uid,
              loginId: finalLoginId,
              fullName: r.fullName.slice(0, 100),
              assignedBatchIds,
              recoveryEmail: '',
              recoveryEmailVerified: false,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });

            opCount += 4;
            credentials.push({
              fullName: r.fullName,
              loginId: finalLoginId,
              temporaryPassword: r.temporaryPassword,
              role: 'Teacher Guardian',
              branchOrScope: params.selectedBatch?.name || 'First Year Engineering',
            });
          }

          processedInSlice += 1;
          params.onProgress?.({
            processed: credentials.length + failed.length,
            total: totalValidRows,
            succeeded: credentials.length,
            failed: failed.length,
            mode: 'CLIENT_PACED',
            currentChunk: clientChunkIdx,
            totalChunks: clientTotalChunks,
          });
          await new Promise((res) => setTimeout(res, 150));
        } catch (err: unknown) {
          const code = (err as { code?: string })?.code || '';
          if (
            code === 'auth/operation-not-allowed' ||
            code === 'auth/configuration-not-found'
          ) {
            if (opCount > 0) {
              await batch.commit().catch(() => {});
            }
            if (params.role === 'STUDENT') {
              remainingStudents = remainingStudents.slice(processedInSlice);
            } else {
              remainingTgs = remainingTgs.slice(processedInSlice);
            }
            await persistCheckpoint(
              remainingStudents,
              remainingTgs,
              'PARTIAL',
              'Account provisioning is disabled in Firebase Auth.'
            );
            return {
              credentials,
              failed,
              authDisabledError:
                'Account provisioning is currently unavailable. Please contact your system administrator.',
            };
          }

          if (code === 'auth/too-many-requests') {
            chunkRateLimited = true;
            break;
          }

          processedInSlice += 1;
          const errMessage =
            err instanceof Error ? err.message : 'Institutional account provisioning failed.';
          failed.push({
            rowNumber: r.rowNumber,
            fullName: r.fullName,
            loginId: r.loginId,
            error: errMessage,
          });
        }
      }

      if (params.role === 'STUDENT') {
        remainingStudents = remainingStudents.slice(processedInSlice);
      } else {
        remainingTgs = remainingTgs.slice(processedInSlice);
      }

      const isAllDone =
        (params.role === 'STUDENT' ? remainingStudents.length : remainingTgs.length) === 0 &&
        !chunkRateLimited;

      if (opCount > 0) {
        try {
          await batch.commit();
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, USERS_COL);
        }
      }

      if (chunkRateLimited) {
        const remCount =
          params.role === 'STUDENT' ? remainingStudents.length : remainingTgs.length;
        const rateLimitMsg = `Client sign-up rate limit reached after creating ${credentials.length} account(s). ${remCount} row(s) are safely saved in your browser recovery buffer — download your credentials or resume remaining accounts in a few minutes (or configure server batch provisioning credentials to bypass rate limits).`;
        await persistCheckpoint(remainingStudents, remainingTgs, 'PARTIAL', rateLimitMsg);
        return {
          credentials,
          failed,
          partialRateLimitError: rateLimitMsg,
        };
      }

      await persistCheckpoint(
        remainingStudents,
        remainingTgs,
        isAllDone ? 'COMPLETED' : 'IN_PROGRESS'
      );
    }

    clearHodSessionCaches();
    return { credentials, failed };
  },

  /**
   * Privileged HOD-Only Permanent User Purge (Student or TG).
   * Permanently deletes the user's existence from Firestore (`users`, `invites`,
   * `studentProfiles` / `tgProfiles` / `tgDirectory`, `studentRequestLocks`,
   * and student / stuck-pending `gatePassRequests`), and calls `/api/recovery/purge-auth-user`
   * to also remove the Firebase Authentication credential when Admin SDK credentials
   * are configured on the server.
   */
  async purgeUserAccountByHOD(params: {
    targetUid: string;
    expectedRole: 'STUDENT' | 'TG';
  }): Promise<PurgeUserResult> {
    const hodSession = await requireActiveHodSession();

    const targetUid = params.targetUid.trim();
    if (!targetUid || targetUid === hodSession.uid) {
      throw new Error('The authorized HOD administrator account cannot be purged.');
    }

    const userRef = doc(db, USERS_COL, targetUid);
    let userSnap;
    try {
      userSnap = await getDoc(userRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `${USERS_COL}/${targetUid}`);
    }

    if (!userSnap.exists()) {
      throw new Error('User account no longer exists in the database.');
    }

    const userData = userSnap.data();
    const actualRole = String(userData.role || '');
    const targetLoginId = String(userData.loginId || '').trim().toLowerCase();
    const targetName = String(userData.displayName || targetLoginId || 'User');

    if (actualRole === 'HOD' || targetLoginId === hodSession.email || targetLoginId === FIXED_HOD_EMAIL) {
      throw new Error('The authorized HOD administrator account cannot be purged.');
    }
    if (actualRole !== params.expectedRole) {
      throw new Error(`Role mismatch: expected ${params.expectedRole}, found ${actualRole}.`);
    }

    const refsToDelete = new Map<string, DocumentReference>();
    refsToDelete.set(userRef.path, userRef);

    // Matching invites (by claimedByUid and loginId)
    try {
      const [invitesByUid, invitesByLogin] = await Promise.all([
        getDocs(query(collection(db, INVITES_COL), where('claimedByUid', '==', targetUid))),
        targetLoginId
          ? getDocs(query(collection(db, INVITES_COL), where('loginId', '==', targetLoginId)))
          : Promise.resolve(null),
      ]);
      invitesByUid.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));
      invitesByLogin?.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, INVITES_COL);
    }

    if (params.expectedRole === 'STUDENT') {
      const profileRef = doc(db, STUDENT_PROFILES_COL, targetUid);
      const lockRef = doc(db, 'studentRequestLocks', targetUid);
      try {
        const [profileSnap, lockSnap, reqSnap, photoSnap] = await Promise.all([
          getDoc(profileRef),
          getDoc(lockRef),
          getDocs(query(collection(db, 'gatePassRequests'), where('studentUid', '==', targetUid))),
          getDocs(query(collection(db, PHOTO_VERSIONS_COL), where('studentUid', '==', targetUid))),
        ]);
        if (profileSnap.exists()) refsToDelete.set(profileRef.path, profileRef);
        if (lockSnap.exists()) refsToDelete.set(lockRef.path, lockRef);
        reqSnap.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));
        photoSnap.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, `gatePassRequests/${targetUid}`);
      }
    } else {
      const tgProfileRef = doc(db, TG_PROFILES_COL, targetUid);
      const tgDirRef = doc(db, TG_DIR_COL, targetUid);
      try {
        const [tgProfileSnap, tgDirSnap, tgReqSnap] = await Promise.all([
          getDoc(tgProfileRef),
          getDoc(tgDirRef),
          getDocs(query(collection(db, 'gatePassRequests'), where('tgUid', '==', targetUid))),
        ]);
        if (tgProfileSnap.exists()) refsToDelete.set(tgProfileRef.path, tgProfileRef);
        if (tgDirSnap.exists()) refsToDelete.set(tgDirRef.path, tgDirRef);

        // Clear any stuck PENDING_TG requests assigned to this purged TG so students aren't locked
        const stuckPendingReqs = tgReqSnap.docs.filter(
          (d) => d.data()?.status === 'PENDING_TG'
        );
        for (const reqDoc of stuckPendingReqs) {
          refsToDelete.set(reqDoc.ref.path, reqDoc.ref);
          const sUid = String(reqDoc.data()?.studentUid || '').trim();
          if (sUid) {
            const stuLockRef = doc(db, 'studentRequestLocks', sUid);
            const stuLockSnap = await getDoc(stuLockRef);
            if (
              stuLockSnap.exists() &&
              stuLockSnap.data()?.activeRequestId === reqDoc.id
            ) {
              refsToDelete.set(stuLockRef.path, stuLockRef);
            }
          }
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, `${TG_PROFILES_COL}/${targetUid}`);
      }
    }

    const allRefs = Array.from(refsToDelete.values());

    let batch = writeBatch(db);
    let opCount = 0;

    const commitCurrentBatch = async () => {
      if (opCount === 0) return;
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `${USERS_COL}/${targetUid}`);
      }
      batch = writeBatch(db);
      opCount = 0;
    };

    for (const ref of allRefs) {
      batch.delete(ref);
      opCount += 1;
      if (opCount >= 400) {
        await commitCurrentBatch();
      }
    }

    await commitCurrentBatch();

    // Also attempt permanent Firebase Authentication deletion via trusted server endpoint
    let authDeleted = false;
    let authNotice: string | undefined;
    try {
      const idToken = await auth.currentUser!.getIdToken();
      const resp = await fetch('/api/recovery/purge-auth-user', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          targetUid,
          expectedRole: params.expectedRole,
        }),
      });
      const json = (await resp.json().catch(() => ({}))) as {
        authDeleted?: boolean;
        reason?: string;
        error?: string;
      };
      if (resp.ok && json.authDeleted) {
        authDeleted = true;
      } else {
        authNotice =
          json.reason ||
          json.error ||
          'Portal records purged; sign-in credential cleanup is pending administrator configuration.';
      }
    } catch {
      authNotice =
        'Portal records purged; could not reach backend server to finalize credential removal.';
    }

    clearHodSessionCaches();
    return {
      targetUid,
      targetName,
      targetLoginId,
      expectedRole: params.expectedRole,
      purgedFirestoreDocs: allRefs.length,
      authDeleted,
      authNotice,
    };
  },

  async purgeStudentAccountByHOD(targetUid: string): Promise<PurgeUserResult> {
    return this.purgeUserAccountByHOD({ targetUid, expectedRole: 'STUDENT' });
  },

  async purgeTGAccountByHOD(targetUid: string): Promise<PurgeUserResult> {
    return this.purgeUserAccountByHOD({ targetUid, expectedRole: 'TG' });
  },

  /**
   * Privileged HOD-Only Bulk Batch + All Students Permanent Purge.
   * Deletes the academic batch record, every student in that batch (`users`, `invites`,
   * `studentProfiles`, `studentRequestLocks`, and all `gatePassRequests`), strips the
   * purged batch from TG directory assignments, and invokes `/api/recovery/purge-batch-auth-users`
   * to bulk-remove Firebase Auth credentials, server recovery challenges, and notification devices/records.
   */
  async purgeBatchAndAllStudentsByHOD(batchId: string): Promise<PurgeBatchResult> {
    const hodSession = await requireActiveHodSession();

    const cleanBatchId = batchId.trim();
    if (!cleanBatchId) {
      throw new Error('Select a valid academic batch to purge.');
    }

    const batchRef = doc(db, 'batches', cleanBatchId);
    let batchSnap;
    try {
      batchSnap = await getDoc(batchRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `batches/${cleanBatchId}`);
    }

    if (!batchSnap.exists()) {
      throw new Error('This academic batch no longer exists in the database.');
    }

    const batchData = batchSnap.data();
    const batchName = String(batchData.name || cleanBatchId).trim();
    const targetNorm = normalizeBatchMatch(batchName);

    let invitesSnap;
    let profilesSnap;
    let studentUsersSnap;
    let tgDirSnap;
    try {
      [invitesSnap, profilesSnap, studentUsersSnap, tgDirSnap] = await Promise.all([
        getDocs(query(collection(db, INVITES_COL), where('role', '==', 'STUDENT'))),
        getDocs(collection(db, STUDENT_PROFILES_COL)),
        getDocs(query(collection(db, USERS_COL), where('role', '==', 'STUDENT'))),
        getDocs(
          query(
            collection(db, TG_DIR_COL),
            where('assignedBatchIds', 'array-contains', cleanBatchId)
          )
        ),
      ]);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, `batches/${cleanBatchId}/students`);
    }

    const refsToDelete = new Map<string, DocumentReference>();
    refsToDelete.set(batchRef.path, batchRef);

    const candidateUids = new Set<string>();
    const matchedInviteIds = new Set<string>();
    const candidateLoginIds = new Set<string>();
    const studentLoginIdsForOtherBatches = new Set<string>();
    const studentUidsInOtherBatches = new Set<string>();

    invitesSnap.docs.forEach((d) => {
      const data = d.data();
      const invBatchId = String(data.batchId || '').trim();
      const invBatchName = String(data.batchName || '').trim();
      const matchesBatch =
        invBatchId === cleanBatchId ||
        (targetNorm !== '' && normalizeBatchMatch(invBatchName) === targetNorm);

      const claimedUid = String(data.claimedByUid || '').trim();
      const loginId = String(data.loginId || '').trim().toLowerCase();

      if (matchesBatch) {
        refsToDelete.set(d.ref.path, d.ref);
        matchedInviteIds.add(d.id);
        if (claimedUid) candidateUids.add(claimedUid);
        if (loginId) candidateLoginIds.add(loginId);
      } else {
        if (claimedUid) studentUidsInOtherBatches.add(claimedUid);
        if (loginId) studentLoginIdsForOtherBatches.add(loginId);
      }
    });

    profilesSnap.docs.forEach((d) => {
      const data = d.data();
      const spBatchId = String(data.batchId || '').trim();
      const spBatchName = String(data.batchName || '').trim();
      const matchesBatch =
        spBatchId === cleanBatchId ||
        (targetNorm !== '' && normalizeBatchMatch(spBatchName) === targetNorm);
      const loginId = String(data.loginId || '').trim().toLowerCase();

      if (matchesBatch) {
        refsToDelete.set(d.ref.path, d.ref);
        candidateUids.add(d.id);
        if (loginId) candidateLoginIds.add(loginId);
      } else {
        studentUidsInOtherBatches.add(d.id);
        if (loginId) studentLoginIdsForOtherBatches.add(loginId);
      }
    });

    const verifiedStudentUids = new Set<string>();
    const verifiedLoginIds = new Set<string>(candidateLoginIds);
    const nonStudentUids = new Set<string>([auth.currentUser!.uid]);

    studentUsersSnap.docs.forEach((d) => {
      const data = d.data();
      const uid = d.id;
      const loginId = String(data.loginId || '').trim().toLowerCase();
      const inviteId = String(data.inviteId || '').trim();

      if (
        loginId === hodSession.email ||
        loginId === FIXED_HOD_EMAIL ||
        uid === hodSession.uid
      ) {
        nonStudentUids.add(uid);
        return;
      }

      const belongsToBatch =
        candidateUids.has(uid) ||
        (inviteId !== '' && matchedInviteIds.has(inviteId)) ||
        (loginId !== '' && candidateLoginIds.has(loginId));

      if (belongsToBatch) {
        verifiedStudentUids.add(uid);
        refsToDelete.set(d.ref.path, d.ref);
        if (loginId) verifiedLoginIds.add(loginId);
      }
    });

    candidateUids.forEach((uid) => {
      if (!nonStudentUids.has(uid)) {
        verifiedStudentUids.add(uid);
      }
    });

    verifiedStudentUids.forEach((uid) => {
      const lockRef = doc(db, 'studentRequestLocks', uid);
      refsToDelete.set(lockRef.path, lockRef);
    });

    const uidList = Array.from(verifiedStudentUids);
    const purgedRequestIds = new Set<string>();

    // Query every gatePassRequest and studentPhotoVersion belonging to any student in this batch (chunks of 30 for Firestore `in`)
    try {
      for (let i = 0; i < uidList.length; i += 30) {
        const chunk = uidList.slice(i, i + 30);
        const [reqSnap, photoSnap] = await Promise.all([
          getDocs(query(collection(db, 'gatePassRequests'), where('studentUid', 'in', chunk))),
          getDocs(query(collection(db, PHOTO_VERSIONS_COL), where('studentUid', 'in', chunk))),
        ]);
        reqSnap.docs.forEach((d) => {
          refsToDelete.set(d.ref.path, d.ref);
          purgedRequestIds.add(d.id);
        });
        photoSnap.docs.forEach((d) => {
          refsToDelete.set(d.ref.path, d.ref);
        });
      }

      // Also catch any historical/orphaned requests tagged with this exact academicBatch name
      if (batchName) {
        const batchReqSnap = await getDocs(
          query(collection(db, 'gatePassRequests'), where('academicBatch', '==', batchName))
        );
        batchReqSnap.docs.forEach((d) => {
          const sUid = String(d.data()?.studentUid || '').trim();
          const sLogin = String(d.data()?.studentLoginId || '').trim().toLowerCase();
          if (
            !studentUidsInOtherBatches.has(sUid) &&
            !studentLoginIdsForOtherBatches.has(sLogin)
          ) {
            refsToDelete.set(d.ref.path, d.ref);
            purgedRequestIds.add(d.id);
            if (sUid && !nonStudentUids.has(sUid)) {
              verifiedStudentUids.add(sUid);
            }
          }
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, `gatePassRequests/batch/${cleanBatchId}`);
    }

    const hodName =
      (auth.currentUser?.displayName || '').trim().slice(0, 100) || 'Dr. Vivek Sharma (HOD)';
    const allDeleteRefs = Array.from(refsToDelete.values());

    const finalUidList = Array.from(verifiedStudentUids);
    const finalLoginList = Array.from(verifiedLoginIds).filter(
      (email) => email && email !== hodSession.email && email !== FIXED_HOD_EMAIL
    );

    const invokeServerBatchPurge = async (serverFullPurge: boolean) => {
      const idToken = await auth.currentUser!.getIdToken();
      const uidChunks: string[][] = [];
      for (let i = 0; i < finalUidList.length; i += 250) {
        uidChunks.push(finalUidList.slice(i, i + 250));
      }
      const loginChunks: string[][] = [];
      for (let i = 0; i < finalLoginList.length; i += 250) {
        loginChunks.push(finalLoginList.slice(i, i + 250));
      }
      const totalRequests = Math.max(uidChunks.length, loginChunks.length, 1);

      let totalAuthDeleted = 0;
      let allAuthDeleted = true;
      let serverPurgeCompleted = false;
      let serverCleanedDocs = 0;
      let serverStudentsCount = finalUidList.length;
      let serverRequestsCount = purgedRequestIds.size;
      let notice: string | undefined;

      for (let idx = 0; idx < totalRequests; idx += 1) {
        const uidChunk = uidChunks[idx] || [];
        const loginChunk = loginChunks[idx] || [];

        const resp = await fetch('/api/recovery/purge-batch-auth-users', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            batchId: cleanBatchId,
            batchName,
            hodName,
            serverFullPurge: serverFullPurge && idx === 0,
            purgedRequestsCount: purgedRequestIds.size,
            studentUids: uidChunk,
            studentLoginIds: loginChunk,
          }),
        });

        const json = (await resp.json().catch(() => ({}))) as {
          success?: boolean;
          serverPurgeCompleted?: boolean;
          cleanedServerRecordsCount?: number;
          purgedStudentsCount?: number;
          purgedRequestsCount?: number;
          authDeleted?: boolean;
          authDeletedCount?: number;
          code?: string;
          reason?: string;
          error?: string;
        };

        if (resp.ok && json.success) {
          totalAuthDeleted += Number(json.authDeletedCount || 0);
          serverCleanedDocs += Number(json.cleanedServerRecordsCount || 0);
          if (typeof json.purgedStudentsCount === 'number') {
            serverStudentsCount = Math.max(serverStudentsCount, json.purgedStudentsCount);
          }
          if (typeof json.purgedRequestsCount === 'number') {
            serverRequestsCount = Math.max(serverRequestsCount, json.purgedRequestsCount);
          }
          if (json.serverPurgeCompleted) {
            serverPurgeCompleted = true;
          }
          if (!json.authDeleted) {
            allAuthDeleted = false;
            notice =
              json.reason ||
              json.error ||
              'Portal records purged; sign-in credential cleanup is pending administrator configuration.';
          }
        } else {
          allAuthDeleted = false;
          notice =
            json.error ||
            json.reason ||
            'Portal records purged; sign-in credential cleanup could not be completed on the server.';
        }
      }

      return {
        totalAuthDeleted,
        allAuthDeleted,
        serverPurgeCompleted,
        serverCleanedDocs,
        serverStudentsCount,
        serverRequestsCount,
        notice,
      };
    };

    let batch = writeBatch(db);
    let opCount = 0;
    let clientPermissionError: unknown = null;

    const commitCurrentBatch = async () => {
      if (opCount === 0) return;
      try {
        await batch.commit();
      } catch (error) {
        const errCode = (error as { code?: string } | undefined)?.code || '';
        const errMsg = error instanceof Error ? error.message : String(error);
        if (
          errCode === 'permission-denied' ||
          errMsg.toLowerCase().includes('missing or insufficient permissions')
        ) {
          clientPermissionError = error;
          throw error;
        }
        handleFirestoreError(error, OperationType.DELETE, `batches/${cleanBatchId}`);
      }
      batch = writeBatch(db);
      opCount = 0;
    };

    try {
      for (const ref of allDeleteRefs) {
        batch.delete(ref);
        opCount += 1;
        if (opCount >= 400) {
          await commitCurrentBatch();
        }
      }

      for (const tgDirDoc of tgDirSnap.docs) {
        const existingIds = Array.isArray(tgDirDoc.data()?.assignedBatchIds)
          ? (tgDirDoc.data().assignedBatchIds as string[])
          : [];
        const nextIds = existingIds.filter((id) => id !== cleanBatchId);
        if (nextIds.length !== existingIds.length) {
          batch.update(tgDirDoc.ref, {
            assignedBatchIds: nextIds,
            updatedAt: serverTimestamp(),
          });
          opCount += 1;
          if (opCount >= 400) {
            await commitCurrentBatch();
          }
        }
      }

      await commitCurrentBatch();
    } catch (error) {
      if (!clientPermissionError) {
        throw error;
      }

      try {
        const fallback = await invokeServerBatchPurge(true);
        if (fallback.serverPurgeCompleted) {
          clearHodSessionCaches();
          return {
            batchId: cleanBatchId,
            batchName,
            purgedStudentsCount: fallback.serverStudentsCount,
            purgedRequestsCount: fallback.serverRequestsCount,
            purgedFirestoreDocs: Math.max(allDeleteRefs.length, fallback.serverCleanedDocs),
            authDeletedCount: fallback.totalAuthDeleted,
            authDeleted: fallback.serverStudentsCount === 0 ? true : fallback.allAuthDeleted,
            authNotice: fallback.notice,
          };
        }
      } catch {
        // Fall through to structured permission diagnostic
      }

      handleFirestoreError(clientPermissionError, OperationType.DELETE, `batches/${cleanBatchId}`);
    }

    // Invoke server endpoint in bounded chunks to bulk-delete Firebase Auth credentials,
    // recoveryChallenges, notification devices/inbox, and tgProfiles batch references.
    let authDeletedCount = 0;
    let authDeleted = true;
    let authNotice: string | undefined;

    try {
      const serverRes = await invokeServerBatchPurge(false);
      authDeletedCount = serverRes.totalAuthDeleted;
      authDeleted = serverRes.allAuthDeleted;
      authNotice = serverRes.notice;
    } catch {
      authDeleted = false;
      authNotice =
        'Portal records purged; could not reach backend server to finalize credential removal.';
    }

    clearHodSessionCaches();
    return {
      batchId: cleanBatchId,
      batchName,
      purgedStudentsCount: finalUidList.length,
      purgedRequestsCount: purgedRequestIds.size,
      purgedFirestoreDocs: allDeleteRefs.length,
      authDeletedCount,
      authDeleted: finalUidList.length === 0 ? true : authDeleted,
      authNotice,
    };
  },

  /**
   * Privileged HOD-Only Bulk All-TG Permanent Purge.
   * Deletes all Teacher Guardian records (`users` role TG, `invites` role TG,
   * `tgProfiles`, `tgDirectory`), clears any stuck `PENDING_TG` `gatePassRequests`
   * along with their matching `studentRequestLocks`, and invokes `/api/recovery/purge-all-tgs-auth-users`
   * to bulk-remove Firebase Auth credentials, server recovery challenges, and notification records.
   * Student accounts, historical completed passes, and the HOD account are preserved.
   */
  async purgeAllTGsByHOD(): Promise<PurgeAllTGsResult> {
    const hodSession = await requireActiveHodSession();

    const hodUid = hodSession.uid;
    let tgUsersSnap;
    let tgInvitesSnap;
    let tgProfilesSnap;
    let tgDirSnap;
    let pendingTgReqsSnap;

    try {
      [tgUsersSnap, tgInvitesSnap, tgProfilesSnap, tgDirSnap, pendingTgReqsSnap] =
        await Promise.all([
          getDocs(query(collection(db, USERS_COL), where('role', '==', 'TG'))),
          getDocs(query(collection(db, INVITES_COL), where('role', '==', 'TG'))),
          getDocs(collection(db, TG_PROFILES_COL)),
          getDocs(collection(db, TG_DIR_COL)),
          getDocs(query(collection(db, 'gatePassRequests'), where('status', '==', 'PENDING_TG'))),
        ]);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, TG_DIR_COL);
    }

    const refsToDelete = new Map<string, DocumentReference>();
    const verifiedTgUids = new Set<string>();
    const verifiedLoginIds = new Set<string>();

    tgUsersSnap.docs.forEach((d) => {
      const uid = d.id;
      const loginId = String(d.data()?.loginId || '').trim().toLowerCase();
      if (uid === hodUid || loginId === hodSession.email || loginId === FIXED_HOD_EMAIL) return;
      refsToDelete.set(d.ref.path, d.ref);
      verifiedTgUids.add(uid);
      if (loginId) verifiedLoginIds.add(loginId);
    });

    tgInvitesSnap.docs.forEach((d) => {
      const claimed = String(d.data()?.claimedByUid || '').trim();
      const loginId = String(d.data()?.loginId || '').trim().toLowerCase();
      if (claimed === hodUid || loginId === hodSession.email || loginId === FIXED_HOD_EMAIL) return;
      refsToDelete.set(d.ref.path, d.ref);
      if (claimed) verifiedTgUids.add(claimed);
      if (loginId) verifiedLoginIds.add(loginId);
    });

    tgProfilesSnap.docs.forEach((d) => {
      const uid = d.id;
      const loginId = String(d.data()?.loginId || '').trim().toLowerCase();
      if (uid === hodUid || loginId === hodSession.email || loginId === FIXED_HOD_EMAIL) return;
      refsToDelete.set(d.ref.path, d.ref);
      verifiedTgUids.add(uid);
      if (loginId) verifiedLoginIds.add(loginId);
    });

    tgDirSnap.docs.forEach((d) => {
      const uid = d.id;
      if (uid === hodUid) return;
      refsToDelete.set(d.ref.path, d.ref);
      verifiedTgUids.add(uid);
    });

    if (refsToDelete.size === 0 && verifiedTgUids.size === 0) {
      throw new Error('There are no Teacher Guardian accounts to delete.');
    }

    const purgedPendingRequestIds = new Set<string>();
    const studentLockChecks: Array<{ reqId: string; studentUid: string }> = [];

    pendingTgReqsSnap.docs.forEach((reqDoc) => {
      const reqTgUid = String(reqDoc.data()?.tgUid || '').trim();
      const studentUid = String(reqDoc.data()?.studentUid || '').trim();
      if (verifiedTgUids.has(reqTgUid) || verifiedTgUids.size > 0) {
        refsToDelete.set(reqDoc.ref.path, reqDoc.ref);
        purgedPendingRequestIds.add(reqDoc.id);
        if (studentUid) {
          studentLockChecks.push({ reqId: reqDoc.id, studentUid });
        }
      }
    });

    if (studentLockChecks.length > 0) {
      const seenStudents = new Set<string>();
      for (const item of studentLockChecks) {
        if (seenStudents.has(item.studentUid)) continue;
        seenStudents.add(item.studentUid);
        const lockRef = doc(db, 'studentRequestLocks', item.studentUid);
        try {
          const lockSnap = await getDoc(lockRef);
          if (
            lockSnap.exists() &&
            purgedPendingRequestIds.has(String(lockSnap.data()?.activeRequestId || ''))
          ) {
            refsToDelete.set(lockRef.path, lockRef);
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.GET, `studentRequestLocks/${item.studentUid}`);
        }
      }
    }

    const hodName =
      (auth.currentUser?.displayName || '').trim().slice(0, 100) || 'Dr. Vivek Sharma (HOD)';
    const allDeleteRefs = Array.from(refsToDelete.values());
    const finalUidList = Array.from(verifiedTgUids).filter((uid) => uid && uid !== hodUid);
    const finalLoginList = Array.from(verifiedLoginIds).filter(
      (email) => email && email !== hodSession.email && email !== FIXED_HOD_EMAIL
    );

    const invokeServerTgPurge = async (serverFullPurge: boolean) => {
      const idToken = await auth.currentUser!.getIdToken();
      const uidChunks: string[][] = [];
      for (let i = 0; i < finalUidList.length; i += 250) {
        uidChunks.push(finalUidList.slice(i, i + 250));
      }
      const loginChunks: string[][] = [];
      for (let i = 0; i < finalLoginList.length; i += 250) {
        loginChunks.push(finalLoginList.slice(i, i + 250));
      }
      const totalRequests = Math.max(uidChunks.length, loginChunks.length, 1);

      let totalAuthDeleted = 0;
      let allAuthDeleted = true;
      let serverPurgeCompleted = false;
      let serverCleanedDocs = 0;
      let serverTgsCount = finalUidList.length;
      let serverPendingRequestsCount = purgedPendingRequestIds.size;
      let notice: string | undefined;

      for (let idx = 0; idx < totalRequests; idx += 1) {
        const uidChunk = uidChunks[idx] || [];
        const loginChunk = loginChunks[idx] || [];

        const resp = await fetch('/api/recovery/purge-all-tgs-auth-users', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            hodName,
            serverFullPurge: serverFullPurge && idx === 0,
            purgedPendingRequestsCount: purgedPendingRequestIds.size,
            tgUids: uidChunk,
            tgLoginIds: loginChunk,
          }),
        });

        const json = (await resp.json().catch(() => ({}))) as {
          success?: boolean;
          serverPurgeCompleted?: boolean;
          cleanedServerRecordsCount?: number;
          purgedTgsCount?: number;
          purgedPendingRequestsCount?: number;
          authDeleted?: boolean;
          authDeletedCount?: number;
          reason?: string;
          error?: string;
        };

        if (resp.ok && json.success) {
          totalAuthDeleted += Number(json.authDeletedCount || 0);
          serverCleanedDocs += Number(json.cleanedServerRecordsCount || 0);
          if (typeof json.purgedTgsCount === 'number') {
            serverTgsCount = Math.max(serverTgsCount, json.purgedTgsCount);
          }
          if (typeof json.purgedPendingRequestsCount === 'number') {
            serverPendingRequestsCount = Math.max(
              serverPendingRequestsCount,
              json.purgedPendingRequestsCount
            );
          }
          if (json.serverPurgeCompleted) {
            serverPurgeCompleted = true;
          }
          if (!json.authDeleted) {
            allAuthDeleted = false;
            notice =
              json.reason ||
              json.error ||
              'Portal records purged; sign-in credential cleanup is pending administrator configuration.';
          }
        } else {
          allAuthDeleted = false;
          notice =
            json.error ||
            json.reason ||
            'Portal records purged; sign-in credential cleanup could not be completed on the server.';
        }
      }

      return {
        totalAuthDeleted,
        allAuthDeleted,
        serverPurgeCompleted,
        serverCleanedDocs,
        serverTgsCount,
        serverPendingRequestsCount,
        notice,
      };
    };

    let batch = writeBatch(db);
    let opCount = 0;
    let clientPermissionError: unknown = null;

    const commitCurrentBatch = async () => {
      if (opCount === 0) return;
      try {
        await batch.commit();
      } catch (error) {
        const errCode = (error as { code?: string } | undefined)?.code || '';
        const errMsg = error instanceof Error ? error.message : String(error);
        if (
          errCode === 'permission-denied' ||
          errMsg.toLowerCase().includes('missing or insufficient permissions')
        ) {
          clientPermissionError = error;
          throw error;
        }
        handleFirestoreError(error, OperationType.DELETE, TG_DIR_COL);
      }
      batch = writeBatch(db);
      opCount = 0;
    };

    try {
      for (const ref of allDeleteRefs) {
        batch.delete(ref);
        opCount += 1;
        if (opCount >= 400) {
          await commitCurrentBatch();
        }
      }

      await commitCurrentBatch();
    } catch (error) {
      if (!clientPermissionError) {
        throw error;
      }

      try {
        const fallback = await invokeServerTgPurge(true);
        if (fallback.serverPurgeCompleted) {
          clearHodSessionCaches();
          return {
            purgedTgsCount: fallback.serverTgsCount,
            purgedPendingRequestsCount: fallback.serverPendingRequestsCount,
            purgedFirestoreDocs: Math.max(allDeleteRefs.length, fallback.serverCleanedDocs),
            authDeletedCount: fallback.totalAuthDeleted,
            authDeleted: fallback.serverTgsCount === 0 ? true : fallback.allAuthDeleted,
            authNotice: fallback.notice,
          };
        }
      } catch {
        // Fall through to structured permission diagnostic
      }

      handleFirestoreError(clientPermissionError, OperationType.DELETE, TG_DIR_COL);
    }

    let authDeletedCount = 0;
    let authDeleted = true;
    let authNotice: string | undefined;

    try {
      const serverRes = await invokeServerTgPurge(false);
      authDeletedCount = serverRes.totalAuthDeleted;
      authDeleted = serverRes.allAuthDeleted;
      authNotice = serverRes.notice;
    } catch {
      authDeleted = false;
      authNotice =
        'Portal records purged; could not reach backend server to finalize credential removal.';
    }

    clearHodSessionCaches();
    return {
      purgedTgsCount: finalUidList.length,
      purgedPendingRequestsCount: purgedPendingRequestIds.size,
      purgedFirestoreDocs: allDeleteRefs.length,
      authDeletedCount,
      authDeleted: finalUidList.length === 0 ? true : authDeleted,
      authNotice,
    };
  },

  async createGuardAccountByHOD(params: {
    fullName: string;
    email: string;
    password: string;
  }): Promise<{ uid: string; email: string; fullName: string }> {
    const hodSession = await requireActiveHodSession();
    const parsed = createGuardSchema.safeParse({
      fullName: params.fullName,
      email: params.email,
      password: params.password,
    });
    if (!parsed.success) {
      throw new Error(parsed.error.errors[0]?.message || 'Invalid guard account details.');
    }

    const cleanFullName = parsed.data.fullName.trim();
    const cleanEmail = parsed.data.email.trim().toLowerCase();

    if (cleanEmail === hodSession.email || cleanEmail === FIXED_HOD_EMAIL) {
      throw new Error('Guard email cannot be the HOD administrator email.');
    }

    const existingSnap = await getDocs(
      query(collection(db, USERS_COL), where('loginId', '==', cleanEmail), limit(1))
    );
    if (!existingSnap.empty) {
      throw new Error('This email address is already registered to another account.');
    }

    const secondaryAuth = getProvisioningAuth();
    let createdAuthUser: User | null = null;
    try {
      let cred;
      try {
        cred = await createUserWithEmailAndPassword(
          secondaryAuth,
          cleanEmail,
          parsed.data.password
        );
      } catch (authErr: unknown) {
        const code = (authErr as { code?: string })?.code || '';
        if (code === 'auth/email-already-in-use') {
          throw new Error('This email address is already registered to another account.');
        }
        throw authErr;
      }

      const guardUid = cred.user.uid;
      createdAuthUser = cred.user;
      await updateProfile(cred.user, { displayName: cleanFullName }).catch(() => {});

      try {
        await setDoc(doc(db, USERS_COL, guardUid), {
          uid: guardUid,
          loginId: cleanEmail,
          role: 'GUARD',
          displayName: cleanFullName,
          accountStatus: 'ACTIVE',
          profileCompleted: true,
          mustChangePassword: false,
          createdBy: hodSession.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (dbErr) {
        await deleteUser(cred.user).catch(() => {});
        handleFirestoreError(dbErr, OperationType.CREATE, `${USERS_COL}/${guardUid}`);
      }

      clearHodSessionCaches();
      return { uid: guardUid, email: cleanEmail, fullName: cleanFullName };
    } finally {
      if (createdAuthUser || secondaryAuth.currentUser) {
        await signOut(secondaryAuth).catch(() => {});
      }
    }
  },

  async toggleGuardAccountStatusByHOD(params: {
    guardUid: string;
    guardName: string;
    nextStatus: 'ACTIVE' | 'DISABLED';
  }): Promise<void> {
    const hodSession = await requireActiveHodSession();
    const guardUid = params.guardUid.trim();
    if (!guardUid || guardUid === hodSession.uid) {
      throw new Error('Invalid security guard account.');
    }

    try {
      await updateDoc(doc(db, USERS_COL, guardUid), {
        accountStatus: params.nextStatus,
        updatedAt: serverTimestamp(),
      });
      clearHodSessionCaches();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${USERS_COL}/${guardUid}`);
    }
  },

  async resetGuardPasswordByHOD(params: {
    guardUid: string;
    newPassword: string;
  }): Promise<{ success: boolean; email: string }> {
    await requireActiveHodSession();
    const parsedPwd = changePasswordSchema.safeParse({
      newPassword: params.newPassword,
      confirmPassword: params.newPassword,
    });
    if (!parsedPwd.success) {
      throw new Error(
        parsedPwd.error.errors[0]?.message ||
          'New password does not meet security requirements.'
      );
    }

    const idToken = await auth.currentUser!.getIdToken();
    const resp = await fetch('/api/recovery/hod-reset-guard-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        guardUid: params.guardUid,
        newPassword: params.newPassword,
      }),
    });

    const data = (await resp.json().catch(() => ({}))) as {
      success?: boolean;
      email?: string;
      code?: string;
      error?: string;
      missingConfig?: string[];
    };

    if (!resp.ok) {
      if (resp.status === 503 && data.code) {
        throw new BackendConfigurationError(
          String(data.code),
          String(data.error || 'Server password reset is not configured.'),
          Array.isArray(data.missingConfig) ? data.missingConfig : []
        );
      }
      throw new Error(String(data.error || 'Failed to reset guard password.'));
    }

    return {
      success: Boolean(data.success),
      email: String(data.email || ''),
    };
  },

  async reassignStudentsTGByHOD(params: {
    studentUids: string[];
    newTgUid: string;
  }): Promise<{ updatedCount: number; assignedTgUid: string; assignedTgName: string }> {
    await requireActiveHodSession();

    const cleanTgUid = params.newTgUid.trim();
    if (!cleanTgUid || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanTgUid)) {
      throw new Error('Select a valid active Teacher Guardian.');
    }

    const uniqueStudentUids = Array.from(
      new Set(
        params.studentUids
          .map((u) => u.trim())
          .filter((u) => /^[a-zA-Z0-9_-]{1,128}$/.test(u))
      )
    );
    if (uniqueStudentUids.length === 0) {
      throw new Error('Select at least one completed student profile to reassign.');
    }

    let tgDirSnap;
    try {
      tgDirSnap = await getDoc(doc(db, TG_DIR_COL, cleanTgUid));
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `${TG_DIR_COL}/${cleanTgUid}`);
    }

    if (!tgDirSnap.exists() || tgDirSnap.data()?.active !== true) {
      throw new Error('The selected Teacher Guardian is no longer active in the directory.');
    }

    const authoritativeTgName = String(tgDirSnap.data()?.fullName || '').trim().slice(0, 100);
    if (authoritativeTgName.length < 2) {
      throw new Error('The selected Teacher Guardian profile is missing a valid display name.');
    }

    let updatedCount = 0;
    let batch = writeBatch(db);
    let opCount = 0;

    const commitBatch = async () => {
      if (opCount === 0) return;
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, STUDENT_PROFILES_COL);
      }
      batch = writeBatch(db);
      opCount = 0;
    };

    for (const studentUid of uniqueStudentUids) {
      batch.update(doc(db, STUDENT_PROFILES_COL, studentUid), {
        assignedTgUid: cleanTgUid,
        assignedTgName: authoritativeTgName,
        updatedAt: serverTimestamp(),
      });
      opCount += 1;
      updatedCount += 1;
      if (opCount >= 400) {
        await commitBatch();
      }
    }

    await commitBatch();
    clearHodSessionCaches();

    return {
      updatedCount,
      assignedTgUid: cleanTgUid,
      assignedTgName: authoritativeTgName,
    };
  },
};
