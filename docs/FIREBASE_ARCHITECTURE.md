# Firebase Architecture — SISTec Digital Gate Pass Management System

## 1. Dedicated Firebase Project Identity
- **Project ID:** `ai-studio-project-gatepass`
- **GCP Project Number:** `443360314362`
- **Cloud Firestore Region:** `asia-south1` (Mumbai)
- **Firestore Database ID:** `ai-studio-gatepassmanageme-7a072f0f-ab23-4b32-8495-2f0917393bf8`
- **Hosting Site:** `ai-studio-project-gatepass.web.app` / `ai-studio-project-gatepass.firebaseapp.com`
- **Billing Plan:** **Spark (Free Tier)** — Blaze has NOT been enabled.

---

## 2. Configured Services, Recovery Verification & Spark Boundaries

| Service | Status | Implementation Details |
|---|---|---|
| **Cloud Firestore** | Provisioned & Active | Native mode in `asia-south1`, named database bound in `src/firebase.ts` and `server/recoveryService.ts`. Real-time `onSnapshot` listeners for active workflow queues and notifications, paired with on-demand cached `getDocs` queries for HOD directories and gate scans. |
| **Firebase Authentication (Primary + Isolated Email-Link Verifier)** | Institutional Email/Password Only | Google Sign-In permanently removed. Students (`@sistec.com`) and TGs (`@tg.com`) always sign in via their institutional login ID; HOD uses `praneetsoni20480@gmail.com`. Recovery email verification runs through an isolated in-memory secondary Auth app (`getRecoveryAuth()`) via `sendSignInLinkToEmail` + `signInWithEmailLink`, followed by immediate temporary shadow-account cleanup (`deleteUser`) so the primary institutional login identity is untouched. |
| **Trusted Node.js Express Backend (`/server.ts`, `/server/recoveryService.ts`)** | Implemented (Spark-Compatible) | Runs on port `3000` serving Vite/SPA + `/api/recovery/*` endpoints (`status`, `forgot-password`, `confirm-reset`) using Firebase Admin SDK + transactional email (`RESEND_API_KEY` or `SMTP_*`). Returns HTTP `503` honestly if external credentials aren't configured. |
| **Firestore Security Rules (`/firestore.rules`)** | Deployed | Zero-Trust ABAC rules enforcing `sign_in_provider == 'password'`, fixed HOD identity, approve-only gate pass transitions, one-time immutable finalized profiles (`studentProfiles`, `tgProfiles`, `users`), and default-deny on `recoveryRateLimits`. |
| **Cloud Functions (`functions/src/index.ts`)** | Reference Only (Requires Blaze) | `hodResetUserPassword` and `hodDeleteTgAccount` callables remain undeployed on Spark Free Tier and surface `SparkPlanLimitationError` transparently. |

---

## 3. Authentication, Onboarding & Password Recovery Workflows

1. **HOD (`praneetsoni20480@gmail.com`):**
   - Logs in strictly via Firebase Auth Email/Password (`sign_in_provider == 'password'`).
   - Forgot password uses `sendPasswordResetEmail()` directly to `praneetsoni20480@gmail.com`.
   - Permanent 20:80 sidebar (`Dashboard`, `Create Batch`, `Gate Pass History`, `Manage Students`, `Manage TGs`, `Manage Guards`, `Gate Scans`).
2. **Teacher Guardian (`@tg.com`) & Student (`@sistec.com`):**
   - **Step 1:** Sign in using HOD-provisioned institutional ID + initial password.
   - **Step 2 (`MandatoryPasswordChangeScreen`):** Change temporary password in Firebase Auth (`mustChangePassword: false`).
   - **Step 3 (`TGOnboardingModal` / `ProfileSetupModal`):** Complete profile details + **Personal Recovery Email** verified via **Firebase Email Link** (`sendSignInLinkToEmail` -> click AI Studio preview redirect `?recoveryVerify=1&...` OR paste the verification URL from the inbox -> `signInWithEmailLink` on isolated `getRecoveryAuth()`).
   - **Step 4 (Atomic Finalization & Permanent Immutability):** Client commits a one-time atomic Firestore `writeBatch` locking `users/{uid}.profileCompleted = true`, `recoveryEmail`, `recoveryEmailVerified = true`, and `studentProfiles`/`tgProfiles` (`profileCompletedAt == request.time`). Profile Edit controls are removed across UI and denied forever in `firestore.rules`.
   - **Step 5 (`Forgot Password?` → `ResetPasswordScreen`):** User enters ONLY their institutional ID (`@sistec.com` / `@tg.com`). Backend verifies finalized & verified status, calls `adminAuth.generatePasswordResetLink(loginId)`, extracts `oobCode`, and emails `/?mode=resetPassword&oobCode=...` exclusively to the verified personal `recoveryEmail`. Submitting a new password updates Auth and revokes refresh tokens.
