# Approval Workflow & Business Rules — SISTec Digital Gate Pass

**Status:** Approved Specification  
**Institution:** SISTec Bhopal  

---

## 1. Request Creation & Submission
1. Student accesses mobile-first dashboard and clicks **CREATE GATE PASS REQUEST**.
2. Pass preview is prefilled with registered student details, photo, branch, batch, parent contact, and assigned TG.
3. Student enters a reason (5–250 characters).
4. On submission, backend transaction verifies:
   - Account is `ACTIVE`.
   - Profile is complete and photo is verified.
   - Assigned TG exists and is active.
   - `studentRequestLocks/{uid}` has NO active/unresolved request.
5. If valid, request is created with status `PENDING_TG`, lock is acquired, and assigned TG queue is updated.

---

## 2. TG Review & Decision
1. Assigned TG receives the request in their mobile dashboard queue (sorted newest first by `createdAt` descending).
2. TG reviews student photo, name, branch, batch, reason, and submission time.
3. TG can:
   - **Approve:** Transaction transitions status to `PENDING_HOD`, records `tgUid` and server timestamp `tgDecidedAt`. Request enters HOD queue.
   - **Reject:** Transaction transitions status to `REJECTED_TG`, records `tgRejectionReason`, releases `studentRequestLocks/{uid}`, allowing the student to submit a fresh request.

---

## 3. HOD Final Review & Decision
1. HOD reviews request in laptop/desktop dashboard (1440px optimized).
2. Reviews student details, photo, reason, TG approval time, and submission time.
3. HOD can:
   - **Approve:**
     - Status transitions to `APPROVED_ACTIVE`.
     - Records `hodUid` and server timestamp `hodDecidedAt`.
     - Backend calculates `expiresAt = hodDecidedAt + 30 minutes`.
     - Digital Gate Pass activates with live reverse countdown.
   - **Reject:**
     - Status transitions to `REJECTED_HOD`.
     - Records `hodRejectionReason`.
     - Releases student request lock.

---

## 4. Strict 30-Minute Validity & Countdown Rules
- Validity duration is **strictly 30 minutes** from HOD approval.
- Closing time (4:00 PM) does NOT truncate validity; an approval at 3:50 PM expires at 4:20 PM.
- Displayed reverse countdown (e.g., `24:38 REMAINING`) calculates against server `expiresAt`.
- Browser refresh or app restart preserves exact remaining time.
- Device clock changes cannot extend pass validity.
- At zero seconds, pass displays `EXPIRED`.
