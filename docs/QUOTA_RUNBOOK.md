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

---

## 5. Optimization CHANGELOG & Rollback Guide

The following optimizations preserve exact user-visible behavior, workflow, data schemas, and security rules while reducing daily Firestore reads, writes, and IndexedDB churn on Spark:

| # | Optimization | Expected Daily Savings | Deployment / Rollback Notes |
| :-: | :--- | :--- | :--- |
| **1** | **Persisted Load More Cursors (`:v2` IDB keys)** (`authService`, `passService`, HOD views, `App.tsx`) | Eliminates ~50–150 wasted page-1 `forceRefresh` reads per Load More after reload (`students`/`tgs`/`guards` resume via `orderBy(documentId())` + `startAfter(id)` with 0 extra reads; `historyPage` uses 1-read `getDoc(lastId)`). | Legacy cache keys fall back safely. Rollback: revert cursor persistence in `authService.ts`, `passService.ts`, `App.tsx`, and HOD management views. |
| **2** | **Persisted Student Search Roster (`students:roster:invites:v1`)** (`authService.searchStudentsForHOD`, `cacheInvalidationService.ts`) | Eliminates ~800 invite reads on first search of each new browser session (`ttl: 30m`, `swr: 12h`, minimal 8-field projection). | Invalidated automatically when `students` or `batches` mutate. Rollback: restore memory-only cache in `searchStudentsForHOD`. |
| **3** | **Lazy TG Student Roster Stream with 2-Min Grace** (`listenerManager`, `authService.subscribeStudentsForTG`, `App.tsx`) | Defers `studentProfiles` (`assignedTgUid == uid`) live snapshot subscription until the TG opens the `STUDENTS` tab; sidebar badges hydrate from warm IDB (`getWarmStudentsForTG`) at 0 reads; tab switches within 2 minutes reuse the live stream with 0 re-attach reads. | Keeps immediate detach default everywhere `gracePeriodMs` is omitted. Rollback: re-enable unconditional `subscribeStudentsForTG` on TG login. |
| **4** | **Bounded HOD Active-Pass Split + 1x Stale Sweep** (`passService.subscribeRequests`, `reconcileStaleHodActivePasses`, `firestore.indexes.json`, `App.tsx`) | Splits HOD `activeQ` into `pendingQ` (`PENDING_TG`/`PENDING_HOD`, `limit(200)`), `approvedActiveQ` (`passActivatedAt >= now - 3h`, `limit(100)`), and `recentQ` (`limit(25)`), plus a once-per-session stale sweep (`limit(25)`). Prevents runaway `APPROVED_ACTIVE` backlog reads. | **Requires Firestore index deployment:** `firebase deploy --only firestore:indexes --project ai-studio-project-gatepass` (adds `gatePassRequests`: `status` ASC + `passActivatedAt` ASC). |
| **5** | **Targeted & Coalesced `refreshHodSummary`** (`types/index.ts`, `App.tsx`, HOD dashboard views) | Coalesces bursts within `1500ms` and only re-reads mutated slices (`batches` / `tgs` / `counts` / `staleHods`); skips unnecessary `staleHods` queries on normal batch/student/TG edits and skips summary reads on Guard mutations. | Full 4-target refresh remains active on manual `Clear All Caches`. Rollback: restore full `Promise.all` inside `refreshHodSummary`. |
| **6** | **Throttled/Deduped `scheduleWarmCache` & Isolated `<LiveClock />`** (`firestoreCacheService`, `passService`, `notificationService`, `authService`, `LiveClock.tsx`, `App.tsx`, role shells) | Skips IndexedDB writes on `fromCache: true` snapshots, deduplicates identical stream signatures, throttles warm writes to 2s trailing edge, and removes the 1-second `<App>` re-render loop (`App.tsx` updates `serverNowMs` only on clock sync, visibility restore, or exact next expiry boundary). | `<LiveClock />` stays `React.memo`-isolated with zero Firestore reads. Rollback: restore `warmCache` / `currentTime` state if needed. |
| **7** | **Expanded Photo Cache Bounds + Persistent Storage** (`indexedDbService`, `photoService`, `App.tsx`) | Raises L1 in-memory photo LRU from 60 to 120 entries, L2 IndexedDB photos store from 250 to 900 entries and 25 MB to 64 MB, and invokes `navigator.storage?.persist()` once per UID session to reduce browser eviction of cached `studentPhotoVersions`. | Backward-compatible (`APP_CACHE_DB_VERSION = 1`). Rollback: restore `60`, `250`, and `25 MB` constants. |
| **8** | **TG Assigned-Student Count Fallback (`tgStudentCount:{uid}`)** (`authService.fetchTgAssignedStudentCount`, `cacheInvalidationService`, `App.tsx`, `TgDashboardShell`) | Shows accurate sidebar badge & summary card count on cold TG login (or expired cache) via a single `getCountFromServer` read (`ttl: 10m`, `swr: 12h`, store `directories`) instead of forcing eager 500-doc `studentProfiles` listener attachment; skipped when warm IDB list is present. | Invalidated on `studentProfiles` & `students` domains; live `tgStudents` remains authoritative once opened. Rollback: remove `fetchTgAssignedStudentCount` call & `tgStudentCount` prop. |
| **9** | **Server-Estimated HOD 3-Hour Window** (`passService.subscribeRequests`, `reconcileStaleHodActivePasses`) | Replaces device `Date.now()` with `getEstimatedServerNow()` when constructing the 3-hour `APPROVED_ACTIVE` live window and stale cutoff so skewed device clocks cannot hide active passes or misclassify stale ones (0 extra reads). | Pure client calculation. Rollback: revert `getEstimatedServerNow()` to `Date.now()`. |
| **10** | **Bounded Multi-Round HOD Stale Sweep** (`passService.reconcileStaleHodActivePasses`) | Clears up to 100 stale `APPROVED_ACTIVE` passes (>3h old) once per HOD session across up to 4 rounds of 25; halts immediately on `<25` docs, round 4, or `isResourceExhaustedActive()`. | Limits worst-case session sweep to 4 bounded list queries + actual expired pass transactions. Rollback: set `MAX_ROUNDS = 1`. |
| **11** | **HOD Pending-Request 200-Cap Notice** (`passService.subscribeRequests`, `App.tsx`) | Surfaces a non-blocking dismissible banner (`"Showing the 200 oldest pending requests"`) if `pendingQ` hits its `limit(200)` cap, preventing silent backlog truncation without extra reads. | Query (`limit(200)`) unchanged. Rollback: omit `onPendingCapWarning` handler in `App.tsx`. |
| **12** | **HOD Override Activate (`PENDING_TG -> APPROVED_ACTIVE`)** (`firestore.rules`, `passService.hodOverrideActivate`, `server/pushService.ts`, `HodDashboardShell.tsx`) | Exceptional bypass when the assigned TG is absent. Reuses existing `PENDING_TG` row inside Tab B with 0 new Firestore listeners, 0 extra reads, no HOD sound alert, and only dispatches student `HOD_APPROVED` push notification. | **Deploy order:** Deploy `firestore.rules` first (`Action: HOD Override Activate` + `isOptionalBool(data, 'hodOverride')`), then push client + `/api/push` backend. Rollback: remove Tab B action button or revert `hodOverride` rules branch. |
| **13** | **TG Reject Full Purge (`POST /api/requests/tg-reject`)** (`server/requestsService.ts`, `server/recoveryService.ts`, `passService.tgReject`, `TgDashboardShell.tsx`) | Lets the assigned TG reject and permanently purge an unresolved `PENDING_TG` request, matching `studentRequestLocks` doc, `notificationEventLocks`, and `notifications` inside one Admin SDK transaction with no rejection records stored. | Uses Admin SDK server endpoint (`TG_REJECT` rate-limit scope, 20 req/min/TG); 0 new client Firestore listeners or rules changes. Rollback: disable `POST /api/requests/tg-reject` route and hide TG Reject button. |

