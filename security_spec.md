# Security Specification & Payload-First TDD — SISTec Digital Gate Pass

## 1. Data Invariants
1. **Default-Deny Perimeter & Password-Only Auth:** No Firestore path is readable or writable unless explicitly permitted. `sign_in_provider == 'password'` is strictly enforced on every rule—Google Sign-In (`google.com`) is permanently rejected.
2. **Fixed HOD Identity & Authoritative Role Integrity:** Only `praneetsoni20480@gmail.com` with `sign_in_provider == 'password'` and `email_verified == true` has HOD privileges. No other account (including any legacy/stale docs) can gain or be assigned `HOD` role, and HOD cannot mutate their own `role` or `loginId`. Arbitrary client self-registration is disabled; all Students and TGs are provisioned by HOD.
3. **Onboarding & Password Change Gate:** Students and TGs cannot create or approve gate passes until `mustChangePassword == false` and `profileCompleted == true` (including verified non-institutional `recoveryEmail`).
4. **PII Isolation:** Phone numbers, parent contacts, and recovery emails reside in `users/{uid}`, `studentProfiles/{uid}`, and `tgProfiles/{uid}` — never exposed via blanket `isSignedIn()` reads. Non-PII TG selection metadata is separated into `tgDirectory/{uid}`.
5. **One-Unresolved-Request Lock Atomicity:** Creating `gatePassRequests/{requestId}` MUST atomically create `studentRequestLocks/{studentUid}` in the same Firestore batch/transaction (`existsAfter()` enforced in rules).
6. **Server-Authoritative 30-Minute Expiry:** On HOD approval (`PENDING_HOD` → `APPROVED_ACTIVE`), Firestore Rules strictly enforce `hodDecidedAt == request.time` and `passActivatedAt == request.time`, and reject expiry/lock deletion until `request.time >= existing().passActivatedAt + duration.value(30, 'm')`.
7. **Strict State Machine & Terminal Locking:** Requests can only follow `PENDING_TG` → (`PENDING_HOD` | `REJECTED_TG`), `PENDING_HOD` → (`APPROVED_ACTIVE` | `REJECTED_HOD`), `APPROVED_ACTIVE` → `EXPIRED` (only when `request.time >= existing().passActivatedAt + duration.value(30, 'm')`). Terminal states (`REJECTED_TG`, `REJECTED_HOD`, `EXPIRED`) are permanently locked.
8. **Append-Only Audit Trail & HOD-Only Permanent Purge:** `gatePassAuditEvents/{eventId}` forbids all updates and deletes; creates must match `actorUid == request.auth.uid` and `timestamp == request.time`. Only the fixed HOD (`praneetsoni20480@gmail.com`) may permanently purge `STUDENT` or `TG` accounts and their associated database records (`users`, `invites`, `studentProfiles`, `tgProfiles`, `tgDirectory`, `studentRequestLocks`, and `gatePassRequests`); HOD self-deletion and non-HOD deletions are strictly denied.
9. **Role-Based Push Isolation & Server-Derived Notification Routing:** `notifications` and `notificationDevices` are server-created/managed only (`allow create: if false` on clients). Recipients are derived exclusively server-side from authoritative Firestore documents (`GATE_PASS_CREATED` → `tgUid`, `TG_APPROVED` → authorized `hodUid`, `HOD_APPROVED` → `studentUid`), protected by idempotent `notificationEventLocks`, single-owner device rebinding on account switch, and strict internal-only `safeInternalUrl` validation.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Target Collection | Attack Vector | Malicious Payload / Action | Expected Result |
|---|---|---|---|---|
| 1 | `users/{uid}` | **Privilege Escalation (Self-Role)** | Student sends `{ role: "HOD", accountStatus: "ACTIVE" }` on create or update | `PERMISSION_DENIED` |
| 2 | `admins/{uid}` | **Google / Unverified Email Spoofing** | Attacker uses `google.com` provider or `email_verified: false` with HOD email | `PERMISSION_DENIED` |
| 3 | `studentProfiles/{uid}` | **PII Blanket Read** | Unrelated Student B calls `getDoc(studentProfiles/studentA)` or `getDocs(studentProfiles)` | `PERMISSION_DENIED` |
| 4 | `gatePassRequests/{id}` | **Onboarding / Password Bypass** | Student with `mustChangePassword: true` or `profileCompleted: false` tries creating a pass | `PERMISSION_DENIED` |
| 5 | `gatePassRequests/{id}` | **30-Min Activation Tampering** | HOD sets `passActivatedAt` to a backdated or future timestamp instead of `request.time` | `PERMISSION_DENIED` |
| 6 | `gatePassRequests/{id}` | **Cross-TG Unauthorized Approval** | TG B attempts to approve a `PENDING_TG` request assigned to TG A (`tgUid != TG B`) | `PERMISSION_DENIED` |
| 7 | `gatePassRequests/{id}` | **Shadow / Ghost Field Injection** | Student updates or creates request with extra field `{ isVerifiedOverride: true }` | `PERMISSION_DENIED` |
| 8 | `gatePassRequests/{id}` | **Orphaned Request (Lock Bypass)** | Student creates `gatePassRequests/{id}` without atomically creating `studentRequestLocks/{uid}` | `PERMISSION_DENIED` |
| 9 | `gatePassRequests/{id}` | **Premature Expiry / Terminal Mutation** | Student attempts to transition `APPROVED_ACTIVE` → `EXPIRED` before `passActivatedAt + 30m`, or mutate `REJECTED_HOD` | `PERMISSION_DENIED` |
| 10 | `gatePassRequests/{id}` | **ID Poisoning & Resource Exhaustion** | Client uses 500-char doc ID `../invalid$id` or 1MB `reason` string | `PERMISSION_DENIED` |
| 11 | `gatePassRequests/{id}` | **Client Clock / Timestamp Forgery** | Client supplies custom `createdAt` or `hodDecidedAt` not equal to `request.time` | `PERMISSION_DENIED` |
| 12 | `gatePassAuditEvents/{id}` | **Audit Tampering / Deletion** | Any user (even HOD) attempts `updateDoc` or `deleteDoc` on an audit log entry | `PERMISSION_DENIED` |

