# Firestore Spark Quota Runbook — SISTec Digital Gate Pass

This runbook covers how the SISTec Digital Gate Pass portal behaves on **Firebase Spark** (50,000 reads/day, 20,000 writes/day, 20,000 deletes/day; resets daily at **00:00 Pacific Time / 12:30 PM IST**) and what operators should do if quota is ever exhausted.

---

## 1. Symptoms of Daily Quota Exhaustion

- An amber notice banner appears at the top of the portal: **"Service is busy, try again later."**
- Browser console logs a structured `resource-exhausted` diagnostic from `logFirestoreError`.
- HOD admin screens (`Students`, `TGs`, `Guards`) display: *"Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset."*

---

## 2. What Keeps Working vs. What Pauses

| Capability | Status During Quota Exhaustion |
| :--- | :--- |
| **Active 30-Minute Gate Passes & Live Countdowns** | **Continues running** from in-memory snapshot state and synced server clock offset (`GET /api/server-time`). |
| **Guard QR Verification (Loaded Passes)** | Already-loaded UI stays intact; no `gateScans` audit writes are performed (removed in Phase 1). |
| **Already-Loaded Admin Lists (`Students`, `TGs`, `Guards`)** | **Preserved on screen** without blanking or crashing; `Refresh` and `Load More` skip forced reads until recovery. |
| **Retry Loops & Expiry Reconciliation** | **Paused** automatically (`authService.getUserDocWithRetry` stops retrying on `resource-exhausted`; `App.tsx` pauses expiry backfill transactions and forced clock syncs) so remaining Spark quota is not burned. |
| **Bulk Excel Imports & Batch Purges** | Paused; partial provisioning jobs remain safely saved in IndexedDB (`provisioningBufferStorage`) to resume after reset. |

---

## 3. Automatic Recovery Mechanism

1. While the quota banner is visible and the user's browser tab is active (`visibilityState === 'visible'`), `src/App.tsx` runs a lightweight **10-minute recovery probe** (`getDoc(doc(db, 'users', currentUser.uid))` — **1 document read per 10 minutes**, zero polling when tab is hidden).
2. As soon as Spark daily quota resets and that single read succeeds:
   - `clearResourceExhausted()` dismisses the amber banner automatically.
   - `listenerEpoch` increments, cleanly re-attaching real-time listeners (`gatePassRequests`, `notifications`, `studentProfiles`, `tgProfiles`, and HOD summary).
   - Auto-expiration reconciliation resumes with role-staggered backoff.

---

## 4. Operator & HOD Actions During an Incident

1. **Stop repeated manual refreshes** on HOD `Students` / `TGs` / `Guards` views and postpone Excel roster imports or whole-batch purges until after the daily quota reset (`12:30 PM IST` / `00:00 PT`).
2. **Keep one operational HOD/TG tab open** if awaiting reset — automatic recovery re-subscribes without requiring manual logout.
3. **Audit Usage in Firebase Console**:
   - Open **Firebase Console → Firestore Database → Usage** (`ai-studio-project-gatepass`, database `ai-studio-gatepassmanageme-7a072f0f-ab23-4b32-8495-2f0917393bf8`).
   - Identify spikes by collection (`invites`, `studentProfiles`, `users`, `gatePassRequests`).
   - Verify **Vercel Logs** for unexpected `/api/recovery/*` traffic if `recoveryRateLimits` reads/writes climbed.
4. **Never click manual DB wipe/delete scripts during an active incident** unless isolating corrupted data after quota resets.
