# Implementation Status — SISTec Digital Gate Pass Management System

**Target Project:** `ai-studio-project-gatepass` (`asia-south1`, Spark Free Tier)  
**Database ID:** `ai-studio-gatepassmanageme-7a072f0f-ab23-4b32-8495-2f0917393bf8`

---

## 1. Module Status Matrix

| Module / Feature | Status | Backend / Security Binding | Notes |
|---|---|---|---|
| **Firebase Initialization (`src/firebase.ts`)** | Complete | Live SDK + Named DB + `getRecoveryAuth()` + `functions` (`asia-south1`) | Email/Password only across all roles; Google Sign-In permanently disabled. |
| **Verified Recovery Email via Firebase Email Link (`ProfileSetupModal.tsx`, `TGOnboardingModal.tsx`, `authService.ts`)** | Complete | `sendSignInLinkToEmail` + `signInWithEmailLink` on isolated in-memory Auth (`getRecoveryAuth()`) + `deleteUser` cleanup | 6-digit OTP completely removed. Supports both AI Studio preview redirect URL (`?recoveryVerify=1&...`) and pasting the verification URL from email inbox. Atomically finalizes & permanently locks Student/TG profiles via `writeBatch` + `firestore.rules`. |
| **Express Forgot-Password Server (`server.ts`, `server/recoveryService.ts`)** | Complete (Needs Env Vars for Email Delivery) | Node.js Express + Firebase Admin SDK + Resend/SMTP | Serves Vite/SPA + `/api/recovery/status`, `/forgot-password`, and `/confirm-reset` on port `3000`. Returns HTTP `503` if Admin SDK credentials or `RESEND_API_KEY`/`SMTP_*` are unset. |
| **Institutional Login & Forgot Password (`LoginPage.tsx`, `ResetPasswordScreen.tsx`)** | Complete | Firebase Auth Email/Password + `/api/recovery/forgot-password` + `/api/recovery/confirm-reset` | HOD resets via `sendPasswordResetEmail`; Students & TGs enter institutional ID (`@sistec.com`/`@tg.com`) and receive `?mode=resetPassword&oobCode=...` link exclusively at their verified personal recovery email. |
| **Mandatory Password Change (`MandatoryPasswordChangeScreen.tsx`)** | Complete | Firebase Auth `updatePassword` + `users/{uid}.mustChangePassword = false` | Non-bypassable Gate 1 for newly provisioned Students & TGs. |
| **HOD 20:80 Portal, Vaults & Approve-Only Gate Pass Workflow** | Complete | Live Firestore `onSnapshot` listeners + `firestore.rules` | Displays Recovery Email Verification status (`Verified (masked)` / `Pending`) inside Student & TG Vaults, plus `Manage Guards` (`GuardsManagementView.tsx`). |
| **Security Guard Role & QR Gate Pass Verification (`GuardDashboardShell.tsx`, `guardScanService.ts`, `DigitalGatePassView.tsx`)** | Complete | `qrcode.react`, `html5-qrcode`, 128-bit `qrNonce` | HOD generates unguessable `GP1.<requestId>.<qrNonce>` on final approval; Guards verify live QR passes with server-synced 30m expiration and session-local re-scan detection (no Firestore scan-log writes). |
| **Blaze-Only Cloud Functions (`functions/src/index.ts`)** | Reference Only (Blocked on Spark) | Firebase Functions v2 | `hodResetUserPassword` and `hodDeleteTgAccount` require Blaze billing to deploy; surface `SparkPlanLimitationError` transparently. |
| **Security Rules (`firestore.rules`)** | Updated (Publish Check Required) | `ai-studio-project-gatepass` (16 blueprint collections) | Enforces immutable profile creation (`studentProfiles`, `tgProfiles`, `users`), `isGuard()` single-document pass/photo verification, `qrNonce` integrity, and strict role isolation (`gateScans` and `gatePassAuditEvents` removed under default-deny). |

---

## 2. Deployment & Configuration Checklist
1. **Firebase Console (Required for Recovery Email Link Verification):**
   - Enable **Authentication → Sign-in method → Email/Password → Email link (passwordless sign-in)**.
   - Add AI Studio hosts (`ais-dev-cq2hlllj5h7b3nfp6wcgdw-685021036868.asia-southeast1.run.app` and `ais-pre-cq2hlllj5h7b3nfp6wcgdw-685021036868.asia-southeast1.run.app`) under **Authentication → Settings → Authorized domains** for direct 1-click redirect (copy-paste URL from inbox also works immediately without custom domain setup).
2. **Server Environment Variables (Required for Forgot Password Reset Emails):**
   - `FIREBASE_SERVICE_ACCOUNT_JSON` (or `GOOGLE_APPLICATION_CREDENTIALS`) for Firebase project `ai-studio-project-gatepass`.
   - `RESEND_API_KEY` **OR** (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`) + `EMAIL_FROM`.
   - Optional: `APP_BASE_URL` (your deployed origin).
