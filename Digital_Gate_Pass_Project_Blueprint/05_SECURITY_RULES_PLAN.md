# Security Rules and Threat Mitigation Plan — SISTec Digital Gate Pass

**Status:** Approved Security Architecture  
**Principle:** Defense in Depth & Zero Trust on Frontend  

---

## 1. Threat Vectors and Architectural Mitigations

| Threat Vector | Frontend Protection | Backend / Database Enforcement |
| :--- | :--- | :--- |
| **Tampering with Role / Authority** | Role-based routing and conditional UI | Role verified via Firebase Auth custom claims & trusted Cloud Functions middleware. Direct writes to `users/{uid}` denied. |
| **Tampering with Approval State** | Controls hidden/disabled | All status transitions executed via callable Cloud Functions using Firestore transactions; direct client writes to `gatePassRequests` denied in Firestore Rules. |
| **Manipulating 30-Minute Expiry** | Visual countdown rendered from `expiresAt` | `expiresAt` computed strictly on backend (`hodDecidedAt + 30m`). Validity verified against server timestamp, not device clock. |
| **Concurrent Duplicate Requests** | Button disabled on submission | Backend transaction checks and sets `studentRequestLocks/{uid}`. Fails if lock already exists. |
| **Unauthorized Photo Access** | Photo shown only in permitted views | Storage Rules restrict read/write access to authenticated owner, assigned TG, and HOD (`students/{uid}/*`). |
| **Plaintext Credential Leakage** | Never logged or cached in client | In-memory crypto generation; temporary passwords exported in transient Excel download, never persisted in Firestore. |
| **Synthetic Email Abuse** | Synthetic addresses used for Auth login only | Firebase password resets to `@sistec.com` / `@tg.com` blocked. Personal recovery email verification architecture used. |

---

## 2. Cloud Functions Authorization Middleware
Every sensitive callable Cloud Function must execute:
1. `validateAuth(context)`: Ensures valid ID token.
2. `requireActiveAccount(uid)`: Verifies user status is `ACTIVE`.
3. `requireRole(role)`: Verifies caller possesses required role (`HOD`, `TG`, or `STUDENT`).
4. `validateAssignment(studentUid, tgUid)`: Confirms student is legitimately assigned to TG.
5. `validateInput(schema, data)`: Runtime schema validation via Zod.
6. `recordAuditEvent(event)`: Appends immutable audit entry to `gatePassAuditEvents`.
