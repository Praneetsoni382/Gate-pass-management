# Development Roadmap & Phase Plan — SISTec Digital Gate Pass

**Status:** Active Execution Roadmap  
**Repository:** Single private GitHub repository, `main` branch only  
**Firebase Project:** Dedicated fresh project (`sistec-gatepass-9481`)  

---

## Phase Execution Checklist

### Phase 0 — Baseline & Repository Scaffolding (In Progress)
- [x] Extract and audit blueprint documents.
- [x] Create separate, dedicated Firebase project (`sistec-gatepass-9481`).
- [x] Register Web App (`SISTec Digital Gate Pass Web`).
- [x] Scaffold Vite + React + TypeScript + Tailwind CSS project.
- [x] Copy official SISTec logo and digital gate pass visual reference.
- [x] Configure Firebase emulator suite and environment files (`.env`, `.env.example`, `.firebaserc`, `firebase.json`).
- [x] Reconcile and update 6 markdown reference documents.
- [ ] Initialize Git repository baseline on `main` branch.

### Phase 1 — Firebase Foundation & Firestore Setup
- [ ] Confirm Firestore Database region with owner (`asia-south1` Mumbai recommended).
- [ ] Deploy/configure baseline Firestore and Storage Security Rules.
- [ ] Validate emulator connectivity for Auth, Firestore, and Storage.

### Phase 2 — Identity, Provisioning & Recovery Architecture
- [ ] Implement HOD bootstrap mechanism.
- [ ] Implement synthetic login ID generation (`abc+527@sistec.com` and `xyz+184@tg.com`).
- [ ] Cryptographic temporary password generation and Excel credential export.
- [ ] First-login forced password change workflow.
- [ ] Mandatory profile setup (with live camera photograph capture) and personal recovery email verification.

### Phase 3 — Batch & User Administration (HOD Portal)
- [ ] Academic batch creation and archiving (`2025–29`, `2024–28`).
- [ ] Student Excel import with validation, preview, and duplicate prevention.
- [ ] Teacher Guardian Excel import and assignment mapping.
- [ ] Credential export with confidentiality banner.

### Phase 4 — Gate Pass Request Engine & Concurrency Locking
- [ ] Student mobile-first request creation UI with A4 preview.
- [ ] Transactional request locking (`studentRequestLocks/{uid}`).
- [ ] Teacher Guardian mobile-first queue, detail inspection, and approve/reject actions.
- [ ] HOD desktop-first queue (1440px), detail inspection, and final approve/reject actions.

### Phase 5 — Digital Gate Pass & Live Reverse Countdown
- [ ] High-fidelity implementation of approved SISTec Digital Gate Pass design.
- [ ] Student photo, Gate Pass No., Branch, Batch, Parent contact, Reason.
- [ ] TG & HOD authorization badges and digital seal with checkmark.
- [ ] Exact 30-minute validity enforcement from server HOD approval timestamp.
- [ ] Resilient reverse countdown timer (e.g., `24:38 REMAINING`) resistant to refresh and clock manipulation.
- [ ] A4 print layout and phone-friendly active pass view.

### Phase 6 — Reports, Audit Trail & Hardening
- [ ] HOD KPI dashboard (Total students, TGs, Pending TG, Pending HOD, Approved today, Rejected).
- [ ] Request history, filtering, search, and export.
- [ ] Append-only audit log viewer.
- [ ] Security rules validation, concurrency testing, and release gate verification.
