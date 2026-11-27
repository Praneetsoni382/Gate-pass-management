# Security Implementation — SISTec Digital Gate Pass Management System

## 1. Zero-Trust Security Architecture
All direct browser access to Cloud Firestore is governed by `/firestore.rules`, recovery email inbox ownership verification uses Firebase Auth Email Link (`sendSignInLinkToEmail` + `signInWithEmailLink`) on an isolated in-memory Auth instance (`getRecoveryAuth()`), and institutional Forgot Password resets run inside `/server/recoveryService.ts` using Firebase Admin SDK.

### Core Enforcement Layers
1. **Global Default-Deny Perimeter:** `match /{document=**} { allow read, write: if false; }` denies every undefined path by default, alongside explicit `allow read, write: if false;` on `recoveryRateLimits`.
2. **Strict Email/Password Provider Lock:** `isSignedIn()` requires `request.auth != null && request.auth.token.firebase.sign_in_provider == 'password'`.
3. **Fixed HOD Identity Lock:** `isBootstrappedAdmin()` / `isHOD()` exclusively trusts `request.auth.token.email == 'praneetsoni20480@gmail.com'`.
4. **Non-Bypassable Password Rotation & Onboarding Gates:**
   - `isCompletedTG()` and `isCompletedStudent()` enforce `mustChangePassword == false && profileCompleted == true`.
   - `users/{uid}` self-updates are restricted strictly to `['mustChangePassword', 'updatedAt']` during Gate 1 (`true -> false`), and to a single one-time transition (`existing().profileCompleted == false && incoming().profileCompleted == true && incoming().recoveryEmailVerified == true`) during Gate 2.
5. **Permanent Profile & Recovery Email Immutability:**
   - `studentProfiles/{uid}` permits only one-time creation when `!exists(...)`, `mustChangePassword == false`, `profileCompleted == false`, `recoveryEmailVerified == true`, and `profileCompletedAt == request.time`, and permanently denies all `update` and `delete` operations (`if false`).
   - `tgProfiles/{uid}` allows only HOD creation (`recoveryEmailVerified == false`, no `profileCompletedAt`) and a single TG update while `!('profileCompletedAt' in existing()) && profileCompleted == false`, setting `profileCompletedAt == request.time`. `delete` is permanently denied (`if false`).
   - HOD client updates to `users/{uid}` are restricted to `['accountStatus', 'updatedAt']` and can never alter finalized profile or recovery fields.
6. **Firebase Email Link Recovery Verification & Session Isolation:**
   - Rejects `@sistec.com`, `@tg.com`, and `praneetsoni20480@gmail.com` in frontend Zod, Express backend, and Firestore regex rules.
   - Uses a dedicated in-memory secondary Auth app (`getRecoveryAuth()`) so verifying a personal inbox never signs out or alters the student/TG's `@sistec.com` / `@tg.com` primary session.
   - Supports both direct AI Studio preview redirect (`?recoveryVerify=1&...` with automatic fallback to `FIREBASE_AUTH_DOMAIN` if preview host isn't yet in Authorized Domains) and pasting the inbox verification link directly in the modal.
   - Immediately removes temporary newly-created shadow Auth users (`deleteUser`) and signs out `getRecoveryAuth()`.
7. **Account-Enumeration-Safe Password Recovery & Token Revocation:**
   - `POST /api/recovery/forgot-password` returns a generic acceptance message regardless of account existence, inactive status, or unverified recovery status, logging eligible requests and `INVALID_RECOVERY_ATTEMPT` events to `gatePassAuditEvents`.
   - Generates Firebase Auth password reset tokens against the user's institutional `loginId` (`adminAuth.generatePasswordResetLink`) and delivers the `?mode=resetPassword&oobCode=...` link exclusively to the verified personal `recoveryEmail`.
   - `POST /api/recovery/confirm-reset` confirms the reset via Firebase Identity Toolkit, calls `adminAuth.revokeRefreshTokens(uid)`, and records `PASSWORD_RESET_COMPLETED`.
8. **Security Guard Role & Cryptographic QR Pass Verification:**
   - `isGuard()` permits active `GUARD` accounts to read (`allow get` only; `allow list` denied) single `gatePassRequests/{requestId}` documents and `studentPhotoVersions/{photoVersionId}` only when tied to an `APPROVED_ACTIVE` pass (`isGuardPhotoForActivePass`), preventing roster or profile enumeration.
   - HOD final approval (`PENDING_HOD` → `APPROVED_ACTIVE`) atomically sets a once-written 128-bit hex `qrNonce` (`^[a-f0-9]{32}$`), verified via strict `GP1.<requestId>.<qrNonce>` parsing, constant-time hex comparison, and server-synced 30-minute expiry validation (`serverTime.ts`).
   - Every verification attempt writes an immutable `gateScans/{scanId}` record (`allow create: if isGuard() && incoming().guardUid == request.auth.uid && incoming().scannedAt == request.time`, `allow get, list: if isHOD()`, `allow update, delete: if false`).

---

## 2. Honest Configuration Boundaries & Audit Notes
- **Firebase Console Prerequisites for Email Link Verification:** Ensure **Authentication → Sign-in method → Email/Password → Email link (passwordless sign-in)** is enabled, and add your AI Studio preview hosts (`ais-dev-...run.app`, `ais-pre-...run.app`) under **Authentication → Settings → Authorized domains** for direct 1-click redirect (copy-paste from inbox works even before adding preview hosts).
- **Server Dependencies Required for Student/TG Password Reset:** Because Firebase Client SDK cannot change a forgotten `@sistec.com` / `@tg.com` password without Admin privileges, `/api/recovery/forgot-password` and `/confirm-link-reset` require `FIREBASE_SERVICE_ACCOUNT_JSON` (or `GOOGLE_APPLICATION_CREDENTIALS`). When transactional email (`RESEND_API_KEY` or `SMTP_*`) is also configured, `?mode=resetPassword&oobCode=...` emails are dispatched directly; when SMTP/Resend is omitted, the app verifies the registered recovery email match on the server and dispatches a Firebase Email Link directly to the verified personal recovery inbox (supporting both clicked redirects and pasted URLs).
- **ESLint Security Rules Audit & JRE Caveat:** `npx eslint firestore.rules` validates rule syntax/security patterns; full live transaction testing against Firestore Emulator requires a Java JRE (`firebase emulators:exec --only firestore,auth "npm test"`).
