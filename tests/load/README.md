# Grafana k6 Load & Concurrency Testing — SISTec Digital Gate Pass

> **WARNING — STAGING ONLY**
> Never run load tests against the live production Firebase database or production Vercel deployment (`allow` guard rejects remote targets unless `ALLOW_STAGING_LOAD_TEST=1` is set). Never use real student, TG, or HOD credentials or dispatch test pushes to live institutional users.

## Scenarios Included (`k6-gatepass-suite.js`)

- **Scenario A**: 5 VUs baseline latency & security headers check (`30s`)
- **Scenario B**: 25 VUs moderate concurrent load (`45s`)
- **Scenario C**: 50 VUs elevated load (`45s`)
- **Scenario D**: 100 VUs sustained 1:30 PM gate-pass rush (`2m 40s`)
- **Scenario E**: 150 VUs controlled stress test (`1m 40s`)
- **Scenario F**: Burst spike (`0 -> 100 VUs` in `10s`)
- **Scenario G**: Duplicate request / notification dispatch race condition (`10 VUs x 5 iterations`)
- **Scenario H**: 150 req/s push configuration & endpoint burst (`20s`)

## Target Thresholds

- `http_req_duration`: `p(95) < 1200ms`, `p(99) < 2500ms`
- `gatepass_unexpected_5xx_rate`: `< 1%`

## Running Against Local / Staging Environment

1. Start local Express/Vite server or isolated staging Firebase project (`npm run dev` on port `3000`).
2. Run read/guard-only scenarios immediately:
   ```bash
   k6 run tests/load/k6-gatepass-suite.js
   ```
3. Run authenticated concurrency scenarios against an isolated staging Firebase project with seeded synthetic student/TG ID tokens:
   ```bash
   STAGING_BASE_URL=https://staging-gatepass.example.vercel.app \
   ALLOW_STAGING_LOAD_TEST=1 \
   STAGING_STUDENT_TOKENS_JSON='["<synthetic-student-jwt>"]' \
   STAGING_TG_TOKENS_JSON='["<synthetic-tg-jwt>"]' \
   STAGING_RACE_REQUEST_ID="GP2026-STAGING01" \
   k6 run tests/load/k6-gatepass-suite.js
   ```
4. Inspect metrics in Firebase Console (Firestore read/write quota & index usage) and Vercel Function Logs (`p95`/`p99` duration, `429` rate limits).
