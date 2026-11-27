# Database Schema — SISTec Digital Gate Pass Management System

- **Firebase Project:** `ai-studio-project-gatepass` (Project Number: `443360314362`)
- **Database Engine:** Cloud Firestore (Native Mode)
- **Named Database ID:** `ai-studio-gatepassmanageme-7a072f0f-ab23-4b32-8495-2f0917393bf8`
- **Location:** `asia-south1` (Mumbai)
- **Blueprint Source:** `/firebase-blueprint.json`

---

## Entity Relationship Overview

```
admins/{uid} ─────────────────────────┐ (Fixed HOD: praneetsoni20480@gmail.com)
                                      ▼
users/{uid} ◄─── invites/{inviteId} (HOD-provisioned roster metadata)
  ├── role == 'STUDENT' ──► studentProfiles/{uid} (Immutable after Email Link verification)
  ├── role == 'TG'      ──► tgDirectory/{uid} & tgProfiles/{uid} (Immutable after Email Link verification)
  ├── role == 'GUARD'   ──► gateScans/{scanId} (Append-only QR verification logs)
  ├── recoveryRateLimits/{limitId}     (Backend-only rate-limit counters)
  └── gatePassRequests/{gatePassNo} ◄──► studentRequestLocks/{studentUid} (1:1 active lock)
           │
           ├──► gatePassAuditEvents/{eventId} (append-only trail)
           └──► gateScans/{scanId} (immutable Guard scan verifications)
```

---

## Collections Reference (Core & Guard Verification)

### 1. `users/{uid}`
Authoritative user account and RBAC role record.
- **Recovery Fields:** `recoveryEmail` (personal email stored strictly for recovery; never `@sistec.com`/`@tg.com` or HOD email), `recoveryEmailVerified` (`boolean`).
- **Access:** Owner `get`; HOD `get`/`list`. Self-update permitted only for Gate 1 (`mustChangePassword: true -> false`) and one-time Gate 2 (`profileCompleted: false -> true`, `recoveryEmail`, `recoveryEmailVerified: true`), permanently locked once `profileCompleted == true`.

### 2. `admins/{uid}`
Authoritative fixed HOD lookup (`praneetsoni20480@gmail.com`). `update`/`delete` denied.

### 3. `invites/{inviteId}`
HOD-provisioned roster metadata (never stores plaintext passwords).

### 4. `batches/{batchId}`
Academic batches managed by HOD (`ACTIVE | ARCHIVED`).

### 5. `tgDirectory/{uid}`
Non-PII Teacher Guardian selection directory. Updates restricted to HOD (`isHOD()`) and one-time TG `fullName` finalization while `profileCompleted == false`.

### 6. `tgProfiles/{uid}`
Private TG profile (`fullName`, `contactNumber`, `assignedBatchIds`, `recoveryEmail`, `recoveryEmailVerified`, `profileCompletedAt`).
- **Access:** HOD may create initial unfinalized placeholder (`recoveryEmailVerified == false`, no `profileCompletedAt`). TG may update exactly once while `profileCompleted == false && !('profileCompletedAt' in existing())`, setting `recoveryEmailVerified == true` and `profileCompletedAt == request.time`. `delete` permanently denied (`false`).

### 7. `studentProfiles/{uid}`
Private Student profile (`contactNumber`, `parentContact`, `branch`, `batchId`, `batchName`, `assignedTgUid`, `photoUrl <= 200KB`, `recoveryEmail`, `recoveryEmailVerified`, `profileCompletedAt`).
- **Access:** Owner Student, assigned TG (`isCompletedTG()`), or HOD may `get`/`list`. Owner may `create` exactly once (`!exists(...)`, `profileCompleted == false`, `recoveryEmailVerified == true`, `profileCompletedAt == request.time`). `update` and `delete` permanently denied (`false`).

### 8. `studentRequestLocks/{uid}`
Concurrency lock enforcing at most one unresolved gate pass request or active pass per student.

### 9. `gatePassRequests/{requestId}`
Approve-only workflow (`PENDING_TG` → `PENDING_HOD` → `APPROVED_ACTIVE` → `EXPIRED`). HOD final approval atomically writes a once-set, immutable 32-char hex `qrNonce` (`^[a-f0-9]{32}$`) used in QR payload `GP1.<requestId>.<qrNonce>`.

### 10. `gatePassAuditEvents/{eventId}`
Append-only audit trail (`update`/`delete` denied). Includes recovery and Guard lifecycle audit actions:
`RECOVERY_EMAIL_VERIFIED`, `PASSWORD_RESET_REQUESTED`, `PASSWORD_RESET_EMAIL_SENT`, `PASSWORD_RESET_COMPLETED`, `INVALID_RECOVERY_ATTEMPT`, `GUARD_CREATED`, `GUARD_STATUS_CHANGED`, `GUARD_PASSWORD_RESET`.

### 11. `recoveryRateLimits/{limitId}` *(Backend-Only)*
Sliding/fixed window counters for `FORGOT_PASSWORD`, `GUARD_PASSWORD_RESET`, and other admin/recovery operations. Client read/write completely denied (`allow read, write: if false;`).

### 12. `recoveryChallenges/{challengeId}` *(Backend-Only)*
Single-use, short-lived (15m) password recovery challenges bound to a verified personal recovery email (`recoveryEmail`). Client read/write completely denied (`allow read, write: if false;`).

### 13. `gateScans/{scanId}` *(Guard Verification Log)*
Immutable scan verification log (`requestId`, `guardUid`, `guardName`, `result: 'VERIFIED' | 'REJECTED'`, `reason`, `scannedAt`).
- **Access:** Active `GUARD` may `create` (`guardUid == request.auth.uid && scannedAt == request.time`); `HOD` may `get` and `list`; `update` and `delete` permanently denied (`if false`).
