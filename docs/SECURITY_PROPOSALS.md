# Firestore Security Hardening Proposals

> **Status:** Proposal Only. Per project change constraints, `firestore.rules` was **not** modified for these items during this pass. Review, test against the Firebase Emulator suite (`npm run test:emulator`), and deploy only during a planned maintenance window.

---

## Proposal A — Require `email_verified == true` on Bootstrap / Email-Matched Admin Branches

### Current State (`firestore.rules`, lines 44–59)
- `isBootstrappedAdmin()` trusts `request.auth.token.email == 'praneetsoni20480@gmail.com'` and `(hasPrimaryAdmin() && getPrimaryAdmin().email == request.auth.token.email)` as long as `sign_in_provider == 'password'`, without asserting `request.auth.token.email_verified == true` inside the rules themselves (currently enforced only in the client at `src/services/authService.ts`).
- `isPrimaryAdminEmailMatch(email)` matches `email == 'praneetsoni20480@gmail.com'` and `getPrimaryAdmin().email == email` regardless of caller verification state.

### Proposed Rule Diff
```diff
     function isBootstrappedAdmin() {
       return isSignedIn()
         && (!hasUserDoc() || getUserData().accountStatus == 'ACTIVE')
         && (
           (hasPrimaryAdmin() && getPrimaryAdmin().uid == request.auth.uid) ||
           (hasUserDoc() && getUserData().role == 'HOD') ||
-          request.auth.token.email == 'praneetsoni20480@gmail.com' ||
-          (hasPrimaryAdmin() && getPrimaryAdmin().email == request.auth.token.email)
+          (request.auth.token.email_verified == true && (
+            request.auth.token.email == 'praneetsoni20480@gmail.com' ||
+            (hasPrimaryAdmin() && getPrimaryAdmin().email == request.auth.token.email)
+          ))
         );
     }
```

### Migration Notes & Risks
- **Migration:** Confirm in **Firebase Console → Authentication** that the authoritative HOD user (`admins/primary.uid`) has `emailVerified: true` before deploying. (The client already blocks HOD access when `!fbUser.emailVerified`, so active production HOD logins already satisfy this.)
- **Risk / Regression Check:** Any automated emulator tests (`tests/emulator/security.emulator.test.ts`) that mint a synthetic HOD test user without setting `email_verified: true` in the token will be denied on bootstrap-email branches unless the test fixture sets `email_verified: true`.
- **Follow-up (optional):** Once `admins/primary` exists in production, remove the hardcoded `'praneetsoni20480@gmail.com'` fallback completely or restrict bootstrap to first-time initialization only.

---

## Proposal B — Server-Attested Recovery Email Verification (Remove Client Self-Assertion)

### Current State (`firestore.rules`, lines 581–600, plus `studentProfiles` / `tgProfiles`)
During Gate 2 onboarding (`profileCompleted: false -> true`), `firestore.rules` permits the signed-in Student or TG to set:
```js
&& incoming().profileCompleted == true
&& incoming().recoveryEmailVerified == true
&& incoming().recoveryEmail is string
```
Because Firestore rules cannot inspect external Brevo token signatures or the secondary Firebase recovery Auth instance (`getRecoveryAuth()`), a modified client calling the Firestore SDK directly could write an arbitrary personal email with `recoveryEmailVerified: true`, then trigger self-service password recovery to an unverified mailbox.

### Recommended Architecture
1. **Server-Side Attestation (Admin SDK Path):**
   - Extend `/api/recovery/verify-profile-token` (or add `/api/recovery/confirm-onboarding-email` for Firebase Email Link mode accepting the `recoveryAuth` ID token where `email_verified == true`) to atomically write a server-owned field or directly update `users/{uid}` via Admin SDK:
     - `recoveryEmail`: verified email
     - `recoveryEmailVerified: true`
   - Update `firestore.rules` so clients **cannot** flip `recoveryEmailVerified` from `false` to `true` or alter `recoveryEmail` on `/users/{uid}` (or require matching a server-written `recoveryAttestations/{uid}` doc created only by Admin SDK).
2. **Proposed `users/{uid}` Rule Diff (once server attestation is live):**
```diff
           // Gate 2: One-time atomic profile finalization; recoveryEmail & recoveryEmailVerified
           // must already be attested by the backend (Admin SDK) or match server attestation.
           (
             isActiveUser()
             && request.auth.uid == uid
             && incoming().role == existing().role
             && incoming().role in ['TG', 'STUDENT']
             && incoming().accountStatus == 'ACTIVE'
             && existing().mustChangePassword == false
             && existing().profileCompleted == false
             && incoming().profileCompleted == true
-            && incoming().recoveryEmailVerified == true
-            && incoming().recoveryEmail is string
-            && incoming().recoveryEmail.size() >= 5
-            && !incoming().recoveryEmail.matches('.*@(sistec|tg)\\.com$')
-            && !isPrimaryAdminEmailMatch(incoming().recoveryEmail)
+            && existing().recoveryEmailVerified == true
+            && incoming().recoveryEmailVerified == existing().recoveryEmailVerified
+            && incoming().recoveryEmail == existing().recoveryEmail
             && incoming().diff(existing()).affectedKeys().hasOnly([
-              'displayName', 'profileCompleted', 'recoveryEmail', 'recoveryEmailVerified', 'updatedAt'
+              'displayName', 'profileCompleted', 'updatedAt'
             ])
           )
```

### Migration Notes & Risks
- **Hard Prerequisite:** Firebase Admin SDK (`FIREBASE_SERVICE_ACCOUNT_JSON` or `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`) **must** be configured in Vercel environment variables. Without Admin SDK credentials on `/api/*`, there is no trusted writer to set `recoveryEmailVerified: true`, which would block Student/TG onboarding.
- **No-Breaking Rollout Order:**
  1. Deploy server changes so both Brevo verification and Firebase Email Link verification persist `recoveryEmail` + `recoveryEmailVerified: true` via Admin SDK.
  2. Update `ProfileSetupModal.tsx` and `TGOnboardingModal.tsx` to refresh/finalize against server-written status.
  3. Only then deploy the tighter `firestore.rules` change and update emulator tests in `tests/emulator/security.emulator.test.ts`.
