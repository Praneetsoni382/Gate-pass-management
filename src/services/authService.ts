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
  reauthenticateWithCredential,
  EmailAuthProvider,
  signOut,
  User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  writeBatch,
  serverTimestamp,
  onSnapshot,
  Unsubscribe,
  DocumentReference,
} from 'firebase/firestore';
import {
  auth,
  db,
  getProvisioningAuth,
  getRecoveryAuth,
  FIREBASE_AUTH_DOMAIN,
  OperationType,
  handleFirestoreError,
  timestampToMillis,
} from '../firebase';
import {
  UserAccount,
  AccountInvite,
  StudentProfile,
  TGProfile,
  TGDirectoryEntry,
  AcademicBatch,
} from '../types';
import { buildAuditEventDoc } from './auditService';
import { batchService } from './batchService';
import { pushService } from './pushService';
import {
  generateStudentLoginId,
  generateTGLoginId,
  makeSafeDocId,
} from '../utils/idGenerator';
import { ImportedStudentRow, ImportedTGRow } from './excelService';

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
const AUDIT_COL = 'gatePassAuditEvents';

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
    createdAt: timestampToMillis(data.createdAt),
    updatedAt: timestampToMillis(data.updatedAt),
  };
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
      if (!isTransient || attempt === retries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastError;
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
        const msg = err instanceof Error ? err.message : 'Authentication resolution failed.';
        callback({ user: null, error: msg });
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

    // ── Fixed HOD Identity Path ────────────────────────────────────────────
    if (email === FIXED_HOD_EMAIL) {
      if (!fbUser.emailVerified) {
        return {
          user: null,
          needsEmailVerification: true,
          firebaseEmail: fbUser.email,
          error:
            'Your HOD email must be verified before accessing administrative controls. Click "Resend Email" to verify.',
        };
      }

      const userRef = doc(db, USERS_COL, fbUser.uid);
      const adminRef = doc(db, ADMINS_COL, fbUser.uid);

      let userSnap;
      try {
        userSnap = await getUserDocWithRetry(userRef);
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, `${USERS_COL}/${fbUser.uid}`);
      }

      if (userSnap.exists()) {
        const account = mapUserDoc(userSnap.data(), fbUser.uid);
        if (account.accountStatus === 'DISABLED') {
          await signOut(auth);
          return { user: null, error: 'This account is disabled.' };
        }
        await batchService.seedDefaultBatchesIfEmpty(fbUser.uid);
        return { user: account };
      }

      // First Password-based login for the fixed HOD email: initialize authoritative HOD records
      const adminSnap = await getDoc(adminRef);
      const batch = writeBatch(db);
      if (!adminSnap.exists()) {
        batch.set(adminRef, {
          uid: fbUser.uid,
          email,
          createdAt: serverTimestamp(),
        });
      }

      const displayName = fbUser.displayName || 'Dr. Vivek Sharma (HOD)';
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

      const audit = buildAuditEventDoc({
        actorUid: fbUser.uid,
        actorRole: 'HOD',
        actorName: displayName,
        action: 'ACCOUNT_PROVISIONED',
        metadata: { source: 'FIXED_HOD_PASSWORD_AUTH' },
      });
      batch.set(doc(db, AUDIT_COL, audit.id), audit.payload);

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
    const userRef = doc(db, USERS_COL, fbUser.uid);
    let userSnap;
    try {
      userSnap = await getUserDocWithRetry(userRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `${USERS_COL}/${fbUser.uid}`);
    }

    if (!userSnap.exists()) {
      await signOut(auth);
      return {
        user: null,
        error:
          'This account has not been provisioned by the HOD. Please sign in with your HOD-issued credentials.',
      };
    }

    const account = mapUserDoc(userSnap.data(), fbUser.uid);

    // Block any stale/legacy non-FIXED_HOD_EMAIL document claiming HOD role
    if (account.role === 'HOD') {
      await signOut(auth);
      return {
        user: null,
        error: 'Unauthorized HOD identity. Only the fixed institutional HOD email may access HOD controls.',
      };
    }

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
            'Email/Password sign-in is not yet enabled in Firebase Console (Authentication → Sign-in method → Email/Password). Please enable it in Firebase Console.',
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
      const msg = err instanceof Error ? err.message : 'Sign-in failed.';
      return { user: null, error: msg };
    }
  },

  async sendHodPasswordReset(emailInput: string): Promise<{ sent: boolean; error?: string }> {
    const cleanEmail = emailInput.trim().toLowerCase();
    if (cleanEmail !== FIXED_HOD_EMAIL) {
      return {
        sent: false,
        error:
          'Direct email password reset is available only for the registered institutional HOD email address.',
      };
    }
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      return { sent: true };
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/user-not-found') {
        return {
          sent: false,
          error:
            'HOD Email/Password account has not been created in Firebase Authentication yet. Add the HOD user in Firebase Console first.',
        };
      }
      const msg = err instanceof Error ? err.message : 'Failed to send password reset email.';
      return { sent: false, error: msg };
    }
  },

  async resendVerificationEmail(): Promise<{ sent: boolean; error?: string }> {
    if (!auth.currentUser) {
      return { sent: false, error: 'No active authentication session.' };
    }
    try {
      await sendEmailVerification(auth.currentUser);
      return { sent: true };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Could not send verification email.';
      return { sent: false, error: msg };
    }
  },

  async reloadCurrentUser(): Promise<AuthResolutionResult> {
    if (!auth.currentUser) return { user: null };
    await auth.currentUser.reload();
    return this.resolveAuthenticatedUser(auth.currentUser);
  },

  async logout(): Promise<void> {
    await pushService.unregisterCurrentDeviceOnLogout();
    await signOut(auth);
  },

  async changePassword(
    uid: string,
    newPassword: string,
    currentPassword?: string
  ): Promise<void> {
    if (!auth.currentUser || auth.currentUser.uid !== uid) {
      throw new Error('Authentication session mismatch.');
    }

    try {
      await updatePassword(auth.currentUser, newPassword);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/requires-recent-login') {
        if (!currentPassword || !auth.currentUser.email) {
          throw new Error('REAUTH_REQUIRED');
        }
        const credential = EmailAuthProvider.credential(
          auth.currentUser.email,
          currentPassword
        );
        await reauthenticateWithCredential(auth.currentUser, credential);
        await updatePassword(auth.currentUser, newPassword);
      } else {
        throw err;
      }
    }

    const userSnap = await getDoc(doc(db, USERS_COL, uid));
    const userData = userSnap.data();
    const batch = writeBatch(db);
    batch.update(doc(db, USERS_COL, uid), {
      mustChangePassword: false,
      updatedAt: serverTimestamp(),
    });
    const audit = buildAuditEventDoc({
      actorUid: uid,
      actorRole: (userData?.role as UserAccount['role']) || 'STUDENT',
      actorName: (userData?.displayName as string) || 'User',
      action: 'PASSWORD_CHANGED',
    });
    batch.set(doc(db, AUDIT_COL, audit.id), audit.payload);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${USERS_COL}/${uid}`);
    }
  },

  subscribeStudentProfile(
    uid: string,
    callback: (profile: StudentProfile | null) => void
  ): Unsubscribe {
    return onSnapshot(
      doc(db, STUDENT_PROFILES_COL, uid),
      (snap) => {
        if (!snap.exists()) {
          callback(null);
          return;
        }
        const d = snap.data();
        callback({
          uid: d.uid,
          loginId: d.loginId,
          fullName: d.fullName,
          contactNumber: d.contactNumber,
          branch: d.branch,
          batchId: d.batchId,
          batchName: d.batchName,
          assignedTgUid: d.assignedTgUid,
          assignedTgName: d.assignedTgName,
          parentContact: d.parentContact,
          photoUrl: d.photoUrl,
          photoPath: d.photoPath || '',
          recoveryEmail: d.recoveryEmail || '',
          recoveryEmailVerified: Boolean(d.recoveryEmailVerified),
          profileCompletedAt: timestampToMillis(d.profileCompletedAt),
          createdAt: timestampToMillis(d.createdAt),
          updatedAt: timestampToMillis(d.updatedAt),
        });
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, `${STUDENT_PROFILES_COL}/${uid}`);
      }
    );
  },

  subscribeTGProfile(
    uid: string,
    callback: (profile: TGProfile | null) => void
  ): Unsubscribe {
    return onSnapshot(
      doc(db, TG_PROFILES_COL, uid),
      (snap) => {
        if (!snap.exists()) {
          callback(null);
          return;
        }
        const d = snap.data();
        callback({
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
        });
      },
      (error) => {
        handleFirestoreError(error, OperationType.GET, `${TG_PROFILES_COL}/${uid}`);
      }
    );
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
            displayName: auth.currentUser?.displayName || '',
            loginId: auth.currentUser?.email || '',
            origin: currentOrigin,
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
          'Firebase Email Link sign-in is disabled. Configure Brevo (BREVO_API_KEY) on the server OR enable "Email link (passwordless sign-in)" in Firebase Console.'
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
      const resp = await fetch('/api/recovery/verify-profile-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: brevoParsed.token,
          recoveryEmail: cleanEmail,
          uid: expectedUid || brevoParsed.uid || auth.currentUser?.uid || '',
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
          'Enable "Email link (passwordless sign-in)" under Firebase Console → Authentication → Sign-in method → Email/Password.'
        );
      }
      throw err;
    }
  },

  async finalizeStudentProfileWithVerifiedEmail(
    profile: StudentProfile & { recoveryEmail: string }
  ): Promise<void> {
    const cleanRecoveryEmail = profile.recoveryEmail.trim().toLowerCase();
    const cleanName = profile.fullName.trim().slice(0, 100);
    const profileRef = doc(db, STUDENT_PROFILES_COL, profile.uid);
    const userRef = doc(db, USERS_COL, profile.uid);

    const batch = writeBatch(db);
    batch.set(profileRef, {
      uid: profile.uid,
      loginId: profile.loginId,
      fullName: cleanName,
      contactNumber: profile.contactNumber.trim(),
      branch: profile.branch.trim().slice(0, 100),
      batchId: profile.batchId,
      batchName: profile.batchName.trim().slice(0, 60),
      assignedTgUid: profile.assignedTgUid,
      assignedTgName: profile.assignedTgName.trim().slice(0, 100),
      parentContact: profile.parentContact.trim(),
      photoUrl: profile.photoUrl,
      photoPath: profile.photoPath || '',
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

    const verifiedAudit = buildAuditEventDoc({
      actorUid: profile.uid,
      actorRole: 'STUDENT',
      actorName: cleanName,
      action: 'RECOVERY_EMAIL_VERIFIED',
      metadata: { method: 'FIREBASE_EMAIL_LINK' },
    });
    const completedAudit = buildAuditEventDoc({
      actorUid: profile.uid,
      actorRole: 'STUDENT',
      actorName: cleanName,
      action: 'PROFILE_COMPLETED',
      metadata: {
        branch: profile.branch.trim().slice(0, 100),
        batch: profile.batchName.trim().slice(0, 60),
        tg: profile.assignedTgName.trim().slice(0, 100),
        immutable: true,
      },
    });
    batch.set(doc(db, AUDIT_COL, verifiedAudit.id), verifiedAudit.payload);
    batch.set(doc(db, AUDIT_COL, completedAudit.id), completedAudit.payload);

    try {
      await batch.commit();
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

    const verifiedAudit = buildAuditEventDoc({
      actorUid: params.uid,
      actorRole: 'TG',
      actorName: cleanName,
      action: 'RECOVERY_EMAIL_VERIFIED',
      metadata: { method: 'FIREBASE_EMAIL_LINK' },
    });
    const completedAudit = buildAuditEventDoc({
      actorUid: params.uid,
      actorRole: 'TG',
      actorName: cleanName,
      action: 'PROFILE_COMPLETED',
      metadata: { immutable: true },
    });
    batch.set(doc(db, AUDIT_COL, verifiedAudit.id), verifiedAudit.payload);
    batch.set(doc(db, AUDIT_COL, completedAudit.id), completedAudit.payload);

    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${TG_PROFILES_COL}/${params.uid}`);
    }
  },

  async getRecoveryBackendStatus(): Promise<{
    ok: boolean;
    adminSdkConfigured: boolean;
    emailProviderConfigured: boolean;
    emailProvider: string | null;
    firebaseLinkResetAvailable: boolean;
    missingConfig: string[];
  }> {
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
          'Firebase Email Link sign-in is disabled. Enable "Email link (passwordless sign-in)" under Firebase Console → Authentication → Sign-in method → Email/Password.'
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
        'The pasted URL is not a valid Firebase email verification link. Right-click "Sign in to ..." in the email → "Copy link address" and paste the full https://... URL.'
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

  subscribeTGDirectory(
    callback: (tgs: TGProfile[]) => void
  ): Unsubscribe {
    const q = query(collection(db, TG_DIR_COL), where('active', '==', true));
    return onSnapshot(
      q,
      (snapshot) => {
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
        callback(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, TG_DIR_COL);
      }
    );
  },

  subscribeAllUsersForHOD(
    callback: (users: UserAccount[]) => void
  ): Unsubscribe {
    const q = query(collection(db, USERS_COL), where('role', 'in', ['HOD', 'TG', 'STUDENT']));
    return onSnapshot(
      q,
      (snapshot) => {
        const users = snapshot.docs.map((d) => mapUserDoc(d.data(), d.id));
        callback(users);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, USERS_COL);
      }
    );
  },

  subscribeAllInvitesForHOD(
    callback: (invites: AccountInvite[]) => void
  ): Unsubscribe {
    return onSnapshot(
      collection(db, INVITES_COL),
      (snapshot) => {
        const list: AccountInvite[] = snapshot.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            id: (d.id as string) || docSnap.id,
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
        });
        callback(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, INVITES_COL);
      }
    );
  },

  subscribeAllStudentProfilesForHOD(
    callback: (profiles: StudentProfile[]) => void
  ): Unsubscribe {
    return onSnapshot(
      collection(db, STUDENT_PROFILES_COL),
      (snapshot) => {
        const list: StudentProfile[] = snapshot.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            uid: d.uid,
            loginId: d.loginId,
            fullName: d.fullName,
            contactNumber: d.contactNumber,
            branch: d.branch,
            batchId: d.batchId,
            batchName: d.batchName,
            assignedTgUid: d.assignedTgUid,
            assignedTgName: d.assignedTgName,
            parentContact: d.parentContact,
            photoUrl: d.photoUrl,
            photoPath: d.photoPath || '',
            recoveryEmail: d.recoveryEmail || '',
            recoveryEmailVerified: Boolean(d.recoveryEmailVerified),
            profileCompletedAt: timestampToMillis(d.profileCompletedAt),
            createdAt: timestampToMillis(d.createdAt),
            updatedAt: timestampToMillis(d.updatedAt),
          };
        });
        callback(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, STUDENT_PROFILES_COL);
      }
    );
  },

  subscribeAllTGProfilesForHOD(
    callback: (profiles: TGProfile[]) => void
  ): Unsubscribe {
    return onSnapshot(
      collection(db, TG_PROFILES_COL),
      (snapshot) => {
        const list: TGProfile[] = snapshot.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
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
        });
        callback(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, TG_PROFILES_COL);
      }
    );
  },

  async getMyStudentInvite(loginId: string): Promise<{ branch?: string; batchId?: string } | null> {
    try {
      const q = query(
        collection(db, INVITES_COL),
        where('loginId', '==', loginId.trim().toLowerCase())
      );
      const snap = await getDocs(q);
      if (snap.empty) return null;
      const d = snap.docs[0].data();
      return {
        branch: typeof d.branch === 'string' ? d.branch : undefined,
        batchId: typeof d.batchId === 'string' ? d.batchId : undefined,
      };
    } catch {
      return null;
    }
  },

  subscribeStudentsForTG(
    tgUid: string,
    callback: (students: StudentProfile[]) => void
  ): Unsubscribe {
    const q = query(
      collection(db, STUDENT_PROFILES_COL),
      where('assignedTgUid', '==', tgUid)
    );
    return onSnapshot(
      q,
      (snapshot) => {
        const list: StudentProfile[] = snapshot.docs.map((docSnap) => {
          const d = docSnap.data();
          return {
            uid: d.uid,
            loginId: d.loginId,
            fullName: d.fullName,
            contactNumber: d.contactNumber,
            branch: d.branch,
            batchId: d.batchId,
            batchName: d.batchName,
            assignedTgUid: d.assignedTgUid,
            assignedTgName: d.assignedTgName,
            parentContact: d.parentContact,
            photoUrl: d.photoUrl,
            photoPath: d.photoPath || '',
            recoveryEmail: d.recoveryEmail || '',
            recoveryEmailVerified: Boolean(d.recoveryEmailVerified),
            profileCompletedAt: timestampToMillis(d.profileCompletedAt),
            createdAt: timestampToMillis(d.createdAt),
          };
        });
        callback(list);
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, STUDENT_PROFILES_COL);
      }
    );
  },

  async getExistingProvisionedLookup(): Promise<{
    loginIds: Set<string>;
    studentKeys: Set<string>;
    tgNames: Set<string>;
  }> {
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
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, INVITES_COL);
    }

    return { loginIds, studentKeys, tgNames };
  },

  async provisionRosterAccounts(params: {
    hodUid: string;
    hodName: string;
    role: 'STUDENT' | 'TG';
    studentRows?: ImportedStudentRow[];
    tgRows?: ImportedTGRow[];
    selectedBatch?: AcademicBatch;
  }): Promise<{
    credentials: ProvisionedCredentialRecord[];
    failed: FailedProvisionRecord[];
    authDisabledError?: string;
  }> {
    if (!auth.currentUser || (auth.currentUser.email || '').toLowerCase() !== FIXED_HOD_EMAIL) {
      throw new Error('Only the authorized HOD account may provision student or TG accounts.');
    }

    const credentials: ProvisionedCredentialRecord[] = [];
    const failed: FailedProvisionRecord[] = [];
    const secondaryAuth = getProvisioningAuth();
    let batch = writeBatch(db);
    let opCount = 0;

    const flushBatchIfNeeded = async (force = false) => {
      if ((opCount >= 380 || (force && opCount > 0))) {
        try {
          await batch.commit();
        } catch (error) {
          handleFirestoreError(error, OperationType.WRITE, USERS_COL);
        }
        batch = writeBatch(db);
        opCount = 0;
      }
    };

    const createAuthWithCollisionRetry = async (
      initialLoginId: string,
      fullName: string,
      password: string,
      role: 'STUDENT' | 'TG'
    ): Promise<{ uid: string; finalLoginId: string }> => {
      let candidate = initialLoginId.trim().toLowerCase();
      for (let attempt = 0; attempt < 4; attempt++) {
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
          if (code === 'auth/email-already-in-use' && attempt < 3) {
            candidate =
              role === 'STUDENT'
                ? generateStudentLoginId(fullName)
                : generateTGLoginId(fullName);
            continue;
          }
          throw err;
        }
      }
      throw new Error('Failed to allocate unique Firebase Auth login ID.');
    };

    if (params.role === 'STUDENT' && params.studentRows) {
      for (const r of params.studentRows.filter((row) => row.isValid)) {
        try {
          const { uid, finalLoginId } = await createAuthWithCollisionRetry(
            r.loginId,
            r.fullName,
            r.temporaryPassword,
            'STUDENT'
          );

          const inviteId = makeSafeDocId('inv', finalLoginId);
          batch.set(doc(db, INVITES_COL, inviteId), {
            id: inviteId,
            loginId: finalLoginId,
            displayName: r.fullName.slice(0, 100),
            role: 'STUDENT',
            branch: r.branch.slice(0, 100),
            batchId: params.selectedBatch?.id || 'batch_2025_29',
            batchName: params.selectedBatch?.name || r.batchName,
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

          opCount += 2;
          await flushBatchIfNeeded();

          credentials.push({
            fullName: r.fullName,
            loginId: finalLoginId,
            temporaryPassword: r.temporaryPassword,
            role: 'Student',
            branch: r.branch,
            batchName: params.selectedBatch?.name || r.batchName,
            branchOrScope: `${r.branch} (${params.selectedBatch?.name || r.batchName})`,
          });
        } catch (err: unknown) {
          const code = (err as { code?: string })?.code || '';
          if (
            code === 'auth/operation-not-allowed' ||
            code === 'auth/configuration-not-found'
          ) {
            return {
              credentials,
              failed,
              authDisabledError:
                'Email/Password Sign-In is disabled in Firebase Console. Enable Authentication → Sign-in method → Email/Password before provisioning accounts.',
            };
          }
          const errMessage =
            err instanceof Error ? err.message : 'Firebase Auth provisioning failed.';
          failed.push({
            rowNumber: r.rowNumber,
            fullName: r.fullName,
            loginId: r.loginId,
            error: errMessage,
          });
          const failAudit = buildAuditEventDoc({
            actorUid: params.hodUid,
            actorRole: 'HOD',
            actorName: params.hodName,
            action: 'PROVISIONING_FAILED',
            metadata: {
              role: 'STUDENT',
              rowNumber: r.rowNumber,
              loginId: r.loginId,
              reason: errMessage.slice(0, 160),
            },
          });
          batch.set(doc(db, AUDIT_COL, failAudit.id), failAudit.payload);
          opCount += 1;
          await flushBatchIfNeeded();
        }
      }
    } else if (params.role === 'TG' && params.tgRows) {
      for (const r of params.tgRows.filter((row) => row.isValid)) {
        try {
          const { uid, finalLoginId } = await createAuthWithCollisionRetry(
            r.loginId,
            r.fullName,
            r.temporaryPassword,
            'TG'
          );

          const inviteId = makeSafeDocId('inv', finalLoginId);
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
          await flushBatchIfNeeded();

          credentials.push({
            fullName: r.fullName,
            loginId: finalLoginId,
            temporaryPassword: r.temporaryPassword,
            role: 'Teacher Guardian',
            branchOrScope: params.selectedBatch?.name || 'First Year Engineering',
          });
        } catch (err: unknown) {
          const code = (err as { code?: string })?.code || '';
          if (
            code === 'auth/operation-not-allowed' ||
            code === 'auth/configuration-not-found'
          ) {
            return {
              credentials,
              failed,
              authDisabledError:
                'Email/Password Sign-In is disabled in Firebase Console. Enable Authentication → Sign-in method → Email/Password before provisioning accounts.',
            };
          }
          const errMessage =
            err instanceof Error ? err.message : 'Firebase Auth provisioning failed.';
          failed.push({
            rowNumber: r.rowNumber,
            fullName: r.fullName,
            loginId: r.loginId,
            error: errMessage,
          });
          const failAudit = buildAuditEventDoc({
            actorUid: params.hodUid,
            actorRole: 'HOD',
            actorName: params.hodName,
            action: 'PROVISIONING_FAILED',
            metadata: {
              role: 'TG',
              rowNumber: r.rowNumber,
              loginId: r.loginId,
              reason: errMessage.slice(0, 160),
            },
          });
          batch.set(doc(db, AUDIT_COL, failAudit.id), failAudit.payload);
          opCount += 1;
          await flushBatchIfNeeded();
        }
      }
    }

    if (credentials.length > 0) {
      const audit = buildAuditEventDoc({
        actorUid: params.hodUid,
        actorRole: 'HOD',
        actorName: params.hodName,
        action: 'CREDENTIALS_EXPORTED',
        metadata: {
          role: params.role,
          batchName: params.selectedBatch?.name || 'All',
          succeeded: credentials.length,
          failed: failed.length,
        },
      });
      batch.set(doc(db, AUDIT_COL, audit.id), audit.payload);
      opCount += 1;
    }

    await flushBatchIfNeeded(true);
    return { credentials, failed };
  },

  /**
   * Privileged HOD-Only Permanent User Purge (Student or TG).
   * Permanently deletes the user's existence from Firestore (`users`, `invites`,
   * `studentProfiles` / `tgProfiles` / `tgDirectory`, `studentRequestLocks`,
   * and student / stuck-pending `gatePassRequests`), writes an immutable
   * `STUDENT_PURGED` / `TG_PURGED` audit record, and calls `/api/recovery/purge-auth-user`
   * to also remove the Firebase Authentication credential when Admin SDK credentials
   * are configured on the server.
   */
  async purgeUserAccountByHOD(params: {
    targetUid: string;
    expectedRole: 'STUDENT' | 'TG';
  }): Promise<PurgeUserResult> {
    if (!auth.currentUser || (auth.currentUser.email || '').toLowerCase() !== FIXED_HOD_EMAIL) {
      throw new Error('Only the authorized HOD account may permanently purge user accounts.');
    }

    const targetUid = params.targetUid.trim();
    if (!targetUid || targetUid === auth.currentUser.uid) {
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

    if (actualRole === 'HOD' || targetLoginId === FIXED_HOD_EMAIL) {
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
        const [profileSnap, lockSnap, reqSnap] = await Promise.all([
          getDoc(profileRef),
          getDoc(lockRef),
          getDocs(query(collection(db, 'gatePassRequests'), where('studentUid', '==', targetUid))),
        ]);
        if (profileSnap.exists()) refsToDelete.set(profileRef.path, profileRef);
        if (lockSnap.exists()) refsToDelete.set(lockRef.path, lockRef);
        reqSnap.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));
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

    const hodName = auth.currentUser.displayName || 'Dr. Vivek Sharma (HOD)';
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

    const audit = buildAuditEventDoc({
      requestId: targetUid,
      actorUid: auth.currentUser.uid,
      actorRole: 'HOD',
      actorName: hodName,
      action: params.expectedRole === 'STUDENT' ? 'STUDENT_PURGED' : 'TG_PURGED',
      metadata: {
        targetUid,
        targetRole: params.expectedRole,
        targetName,
        targetLoginId,
        purgedFirestoreDocs: allRefs.length,
      },
    });
    batch.set(doc(db, AUDIT_COL, audit.id), audit.payload);
    opCount += 1;

    await commitCurrentBatch();

    // Also attempt permanent Firebase Authentication deletion via trusted server endpoint
    let authDeleted = false;
    let authNotice: string | undefined;
    try {
      const idToken = await auth.currentUser.getIdToken();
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
          'Database purged; Firebase Auth credential removal requires server Admin SDK credentials.';
      }
    } catch {
      authNotice =
        'Database purged; could not reach backend server to remove Firebase Auth credential.';
    }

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
};
