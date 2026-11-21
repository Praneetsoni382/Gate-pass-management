# Security Summary

This walkthrough summarizes the security hardening, database protection, backend API safeguards, and concurrency improvements applied to the **SISTec Digital Gate Pass Management System**. All changes preserve the existing institutional workflow (Student -> Assigned TG -> HOD -> 30-Minute Digital Pass), `@sistec.com` / `@tg.com` authentication, personal recovery email verification, push notifications, and UI branding.

## Key Protections Implemented

1. **Database & Identity Integrity (`firestore.rules`, `src/services/passService.ts`)**
   - Enforced active-account validation (`accountStatus == 'ACTIVE'`) across all protected Firestore reads and writes so disabled students, TGs, or sessions cannot continue accessing institutional records.
   - Bound `studentProfiles/{uid}` creation directly to the caller's verified `loginId`, an `ACTIVE` academic batch, and an active entry in `tgDirectory`.
   - Bound `gatePassRequests/{requestId}` and `studentRequestLocks/{uid}` creation directly to the student's authoritative `studentProfiles/{uid}` record and active assigned TG (`assignedTgUid`), blocking client-side identity spoofing, pre-populated approvals, and unauthorized TG reassignment.
   - Coupled request and lock transitions atomically via Firestore transactions and `getAfter()` / `existsAfter()` cross-document rule checks, ensuring duplicate requests cannot race past locks and passes cannot expire prematurely before the server-enforced 30-minute window.
   - Restricted `gatePassAuditEvents` creation strictly by authenticated user role (`STUDENT`, `TG`, `HOD`) and coupled security-critical audit entries to actual state transitions while keeping existing audit records permanently immutable.

2. **Profile Photograph Storage Privacy (`storage.rules`)**
   - Removed the overly broad authenticated read rule under `/students/{uid}/{fileName}`.
   - Restricted photo reads strictly to the owning student or verified HOD account, enforced `image/(jpeg|jpg|png|webp)` MIME types under 1 MB, and kept deletion blocked.

3. **Backend API, Recovery & Notification Hardening (`server/recoveryService.ts`, `server/pushService.ts`, `server/adminFirebase.ts`)**
   - Removed the static fallback HMAC secret in profile email verification and replaced it with `PROFILE_VERIFY_SECRET` env support backed by a cryptographically random per-process key.
   - Enforced `.strict()` Zod schema validation on recovery and push endpoints, capped Express JSON bodies at `64kb` (returning clean HTTP `400`/`413` responses), disabled `X-Powered-By`, and added security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cache-Control: no-store`, and conditional HSTS).
   - Added atomic Firestore transactions for single-use profile/password recovery challenge consumption and enforced shared Firestore sliding-window rate limits across recovery, purge, push registration, and dispatch routes.
   - Added retry-safe per-device delivery state tracking (`PROCESSING`, `RETRYABLE`, `COMPLETED`, `SKIPPED`) on `/api/push/dispatch-event`.
   - Replaced raw error message forwarding on 500 responses with sanitized server logs and structured `requestId` error responses.

4. **Frontend Security & Concurrency Optimization (`src/services/*`, `src/App.tsx`, `vercel.json`)**
   - Replaced 5-digit collision-prone gate-pass suffixes with 32-bit random uppercase hexadecimal IDs (`GPYYYY-XXXXXXXX`), maintaining backward compatibility with historical passes.
   - Bounded real-time listeners across `passService`, `auditService`, `notificationService`, and `authService`, using a dual-merged HOD listener so active/pending approvals are never clipped behind older records.
   - Added role-based expiry polling offsets and cryptographic jitter in `App.tsx`, plus `keepalive: true` on non-blocking notification dispatch.
   - Configured strict HTTP security headers and CSP in `vercel.json` while keeping `Permissions-Policy: camera=(self)` intact for live camera photo capture.

## PoC Verification

- **Database Rules & Contract Tests (`/firestore.rules.test.ts`)**: Verified active-account enforcement, student profile binding, atomic `getAfter()` lock coupling, role-scoped audit integrity, Storage photo access restrictions, and Vercel HTTP security headers.
- **Backend HTTP Boundary Tests (`/tests/api-security.test.ts`)**: Executed live HTTP requests against the Express `createApiApp()` server confirming security headers, clean `400`/`413` handling on malformed and oversized (>64 KB) JSON bodies, strict `401` enforcement across protected endpoints, HMAC tampering and unknown-field rejection on `/api/recovery/verify-profile-token`, zero secret/path leakage on status/config routes, and role-based push eligibility / XSS URL rejection.
- **Concurrency & Bounded-Query Tests (`/tests/pass-concurrency.test.ts`)**: Verified 2,000 collision-free `generateUniqueGatePassNo()` draws, atomic `runTransaction` usage across create/approve/expire flows, `limit()` + server ordering across real-time listeners, staggered expiry polling, and shared Firestore rate-limit / idempotency tracking.
- **Firebase Rules Emulator Suite (`/tests/emulator/security.emulator.test.ts`)**: Comprehensive `@firebase/rules-unit-testing` suite covering all 30 attack vectors, Storage upload/read privacy, atomic transactions, and 30-minute pass expiry (`request.time`), ready to run via `npm run test:emulator` in an environment with Java + Firebase CLI Emulators installed.
- **Grafana k6 Staging Load Suite (`/tests/load/k6-gatepass-suite.js`)**: Multi-scenario load and concurrency suite (5 to 150 VUs, spike rush, duplicate dispatch race, 150 req/s config burst) guarded for non-production staging execution.
