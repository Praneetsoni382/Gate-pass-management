# Database Schema — SISTec Digital Gate Pass Management System

**Status:** Approved Schema Specification  
**Database:** Cloud Firestore  

---

## 1. Firestore Collections

### `users/{uid}`
Authoritative account and authentication metadata.
- `uid`: string (Firebase Auth UID)
- `loginId`: string (e.g. `abc+527@sistec.com`)
- `role`: string (`'HOD' | 'TG' | 'STUDENT'`)
- `displayName`: string
- `accountStatus`: string (`'INVITED' | 'ACTIVE' | 'DISABLED'`)
- `profileCompleted`: boolean
- `mustChangePassword`: boolean
- `recoveryEmail`: string (optional, personal email)
- `recoveryEmailVerified`: boolean
- `createdAt`: timestamp
- `updatedAt`: timestamp

### `batches/{batchId}`
Managed by HOD. Example ID: `batch-2025-29`.
- `name`: string (e.g. `2025–29`)
- `academicYear`: string (e.g. `2025-2029`)
- `departmentId`: string
- `status`: string (`'ACTIVE' | 'ARCHIVED'`)
- `createdAt`: timestamp
- `createdBy`: string (HOD UID)

### `studentProfiles/{uid}`
Complete student registration profile.
- `uid`: string (matches Auth UID)
- `loginId`: string
- `fullName`: string
- `contactNumber`: string (10 digits)
- `branch`: string (e.g. `Artificial Intelligence & Data Science`)
- `batchId`: string
- `batchName`: string (e.g. `2025–29`)
- `assignedTgUid`: string
- `assignedTgName`: string
- `parentContact`: string (10 digits, restricted access)
- `photoPath`: string (private Storage path)
- `photoUrl`: string
- `recoveryEmail`: string
- `profileCompletedAt`: timestamp
- `createdAt`: timestamp

### `tgProfiles/{uid}`
Teacher Guardian profile.
- `uid`: string
- `loginId`: string (e.g. `prof+184@tg.com`)
- `fullName`: string
- `contactNumber`: string
- `assignedBatchIds`: array of strings
- `recoveryEmail`: string
- `profileCompletedAt`: timestamp
- `createdAt`: timestamp

### `gatePassRequests/{requestId}`
Authoritative gate pass document. Example ID: `GP2025-29876`.
- `gatePassNo`: string (e.g. `GP2025-29876`)
- `studentUid`: string
- `studentName`: string
- `studentLoginId`: string
- `branch`: string
- `academicBatch`: string
- `parentContact`: string
- `photoUrl`: string
- `reason`: string
- `status`: string (`'PENDING_TG' | 'PENDING_HOD' | 'APPROVED_ACTIVE' | 'REJECTED_TG' | 'REJECTED_HOD' | 'EXPIRED'`)
- `createdAt`: timestamp
- `updatedAt`: timestamp
- `tgUid`: string
- `tgName`: string
- `tgDecision`: string (`'APPROVED' | 'REJECTED'`)
- `tgDecidedAt`: timestamp
- `tgRejectionReason`: string (optional)
- `hodUid`: string
- `hodName`: string
- `hodDecision`: string (`'APPROVED' | 'REJECTED'`)
- `hodDecidedAt`: timestamp
- `hodRejectionReason`: string (optional)
- `expiresAt`: timestamp (strictly `hodDecidedAt + 30 minutes`)
- `passActivatedAt`: timestamp

### `studentRequestLocks/{uid}`
Concurrency lock to enforce maximum one unresolved request per student.
- `studentUid`: string
- `activeRequestId`: string
- `status`: string (`'PENDING_TG' | 'PENDING_HOD' | 'APPROVED_ACTIVE'`)
- `createdAt`: timestamp
- `expiresAt`: timestamp (if approved)

### `gatePassAuditEvents/{eventId}`
Append-only tamper-resistant audit logs.
- `eventId`: string
- `requestId`: string (optional)
- `actorUid`: string
- `actorRole`: string
- `action`: string
- `fromStatus`: string
- `toStatus`: string
- `timestamp`: timestamp
- `metadata`: map

---

## 2. State Machine

```text
[CREATE REQUEST]
       │
       ▼
  PENDING_TG  ──────────────────►  REJECTED_TG (Lock Released)
       │ (TG Approves)
       ▼
  PENDING_HOD ──────────────────►  REJECTED_HOD (Lock Released)
       │ (HOD Approves, sets expiresAt = now + 30 min)
       ▼
APPROVED_ACTIVE
       │ (now >= expiresAt)
       ▼
    EXPIRED (Lock Released)
```
