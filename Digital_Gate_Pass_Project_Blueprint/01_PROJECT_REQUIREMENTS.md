# Digital Gate Pass Management System — Project Requirements (SISTec)

**Document status:** Approved Baseline (Reconciled with Master Kickoff Specification)  
**Institution:** Sagar Institute of Science and Technology (SISTec), Bhopal, Madhya Pradesh  
**Purpose:** Replaces the manual paper-based college gate pass system with a secure, role-based digital approval workflow.  
**Current scope:** First-year department (~500–600 students, 15–20 Teacher Guardians, 1 HOD, ~10–20 concurrent users). Scalable to full campus.

---

## 1. Problem & Product Objective
The existing manual workflow requires students to obtain physical signatures from their assigned Teacher Guardian (TG) followed by the Head of Department (HOD) signature and seal before showing the pass to security guards. This causes queues, administrative burden, and approval delays.

The digital workflow:
`STUDENT → ASSIGNED TG → HOD → DIGITAL GATE PASS`

- Records authorization only; does NOT track physical exit or return time.
- Authorized by college management as an official substitute for physical signatures and seals.

---

## 2. Three Application Roles
1. **HOD (Desktop/Laptop-First, 1440px reference):**
   - Administrative control, academic batch management, student/TG imports.
   - Account provisioning & credential export.
   - Final approval/rejection queue for department requests.
   - Comprehensive reports, historical records, and audit logs.
2. **Teacher Guardian / TG (Mobile-First for Android/iOS):**
   - Access restricted strictly to assigned students.
   - View and process assigned students' requests (approve or reject with reason).
   - View assigned student details and request history.
3. **Student (Mobile-First for Android/iOS):**
   - Access restricted strictly to own account and profile.
   - Submit gate pass requests (max 1 unresolved request at any time).
   - View live request status, timeline, active pass, and past history.
4. **Security Guard:**
   - Visual inspection only. No login account, no QR codes, no barcodes.
   - Compares live student against registered photograph and active digital pass with live reverse countdown.

---

## 3. Account Provisioning & Login ID Generation
- **Student ID format:** `name+3digits@sistec.com` (e.g., `abc+527@sistec.com`).
- **TG ID format:** `name+3digits@tg.com` (e.g., `abc+184@tg.com`).
- Suffix generation (3-digit random number) and uniqueness check executed on trusted backend.
- Cryptographically secure temporary passwords generated on provisioning.
- HOD downloads one-time Excel export containing names, generated IDs, and temporary passwords.
- Plaintext passwords NEVER stored in Firestore, NEVER logged, and NEVER exposed in client console.
- Suffix collision handled automatically via regeneration loop.

---

## 4. First-Time Login & Recovery Email Architecture
1. User signs in with generated login ID and temporary password.
2. System forces mandatory password change before granting access.
3. User completes mandatory profile.
4. User enters real personal recovery email.
5. Email verified via secure verification mechanism (kept behind provider abstraction; no fake OTPs).
6. Synthetic addresses (`@sistec.com`, `@tg.com`) NEVER receive Firebase password reset emails.

---

## 5. Student Profile & Live Photo Capture
- Mandatory fields: Full name, contact number, branch, academic batch, assigned TG, parent contact number.
- Registration photograph must be captured via **live device camera** (file gallery upload disabled in standard flow).
- Stored in private Firebase Cloud Storage (`students/{uid}/...`). Public read access disabled.
- Routine photo replacement prohibited; authorized HOD correction workflow for exceptions.

---

## 6. One Unresolved Request Rule (Strict)
- A student may have only ONE unresolved gate pass request at a time (`PENDING_TG`, `PENDING_HOD`, or `APPROVED_ACTIVE` within validity).
- Enforced transactionally on backend via `studentRequestLocks/{uid}`.
- Lock released on TG rejection, HOD rejection, or when the approved pass expires.

---

## 7. Pass Validity & Expiry Rule (Strict)
- Pass valid for **EXACTLY 30 MINUTES** from server HOD approval timestamp (`expiresAt = hodApprovedAt + 30 minutes`).
- Example: Approved at 11:35 AM → Expires at 12:05 PM. Approved at 3:50 PM → Expires at 4:20 PM.
- Expiry is calculated and enforced by trusted backend, never by device clock.
- Displayed reverse countdown (e.g., `24:38 REMAINING`) persists across app restarts and clock manipulations.
