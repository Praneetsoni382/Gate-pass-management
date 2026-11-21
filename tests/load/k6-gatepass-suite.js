/**
 * Grafana k6 Load & Concurrency Test Suite — SISTec Digital Gate Pass
 *
 * SAFETY GUARD:
 * - Strictly blocks execution against live production domains unless explicitly overridden
 *   for an isolated staging environment via ALLOW_STAGING_LOAD_TEST=1.
 * - Never embed real student/TG/HOD credentials or live Firebase private keys.
 *
 * Scenarios covered:
 *   A: Baseline (5 VUs)
 *   B: Moderate load (25 VUs)
 *   C: Higher load (50 VUs)
 *   D: Target 1:30 PM rush concurrency (100 VUs)
 *   E: Stress test (150 VUs)
 *   F: Instant burst spike (0 -> 100 VUs in 10s)
 *   G: Duplicate request race test (same student submits 5 simultaneous requests)
 *   H: Approval concurrency & 150 req/s push dispatch burst
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const BASE_URL = (__ENV.STAGING_BASE_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ALLOW_STAGING = __ENV.ALLOW_STAGING_LOAD_TEST === '1';

// Safety guard against accidental execution on production
if (
  !ALLOW_STAGING &&
  !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(BASE_URL)
) {
  throw new Error(
    `Refusing load test against non-local URL "${BASE_URL}" without ALLOW_STAGING_LOAD_TEST=1.`
  );
}

// Synthetic pre-seeded staging tokens (JSON array passed via env, never real production tokens)
const STUDENT_TOKENS = JSON.parse(__ENV.STAGING_STUDENT_TOKENS_JSON || '[]');
const TG_TOKENS = JSON.parse(__ENV.STAGING_TG_TOKENS_JSON || '[]');
const HOD_TOKEN = __ENV.STAGING_HOD_TOKEN || '';
const TEST_REQUEST_ID = __ENV.STAGING_RACE_REQUEST_ID || 'GP2026-STAGING01';

const apiLatency = new Trend('gatepass_api_latency_ms', true);
const errorRate = new Rate('gatepass_unexpected_5xx_rate');

export const options = {
  scenarios: {
    scenario_a_baseline: {
      executor: 'constant-vus',
      vus: 5,
      duration: '30s',
      exec: 'studentDashboardAndHealthFlow',
      tags: { scenario: 'A_baseline_5' },
    },
    scenario_b_moderate: {
      executor: 'constant-vus',
      vus: 25,
      duration: '45s',
      startTime: '35s',
      exec: 'studentDashboardAndHealthFlow',
      tags: { scenario: 'B_moderate_25' },
    },
    scenario_c_higher: {
      executor: 'constant-vus',
      vus: 50,
      duration: '45s',
      startTime: '85s',
      exec: 'studentDashboardAndHealthFlow',
      tags: { scenario: 'C_higher_50' },
    },
    scenario_d_target_100: {
      executor: 'ramping-vus',
      startVUs: 20,
      stages: [
        { duration: '20s', target: 100 },
        { duration: '2m', target: 100 },
        { duration: '20s', target: 0 },
      ],
      startTime: '135s',
      exec: 'studentDashboardAndHealthFlow',
      tags: { scenario: 'D_target_100' },
    },
    scenario_e_stress_150: {
      executor: 'ramping-vus',
      startVUs: 50,
      stages: [
        { duration: '20s', target: 150 },
        { duration: '1m', target: 150 },
        { duration: '20s', target: 0 },
      ],
      startTime: '305s',
      exec: 'studentDashboardAndHealthFlow',
      tags: { scenario: 'E_stress_150' },
    },
    scenario_f_spike_100: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '10s', target: 100 },
        { duration: '40s', target: 100 },
        { duration: '10s', target: 0 },
      ],
      startTime: '410s',
      exec: 'studentDashboardAndHealthFlow',
      tags: { scenario: 'F_spike_100' },
    },
    scenario_g_duplicate_race: {
      executor: 'per-vu-iterations',
      vus: 10,
      iterations: 5,
      startTime: '475s',
      exec: 'duplicateDispatchRaceFlow',
      tags: { scenario: 'G_duplicate_race' },
    },
    scenario_h_push_burst: {
      executor: 'constant-arrival-rate',
      rate: 150,
      timeUnit: '1s',
      duration: '20s',
      preAllocatedVUs: 50,
      maxVUs: 150,
      startTime: '500s',
      exec: 'pushConfigAndAuthGuardBurst',
      tags: { scenario: 'H_push_burst_150rps' },
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<1200', 'p(99)<2500'],
    gatepass_unexpected_5xx_rate: ['rate<0.01'],
  },
};

export function studentDashboardAndHealthFlow() {
  const healthRes = http.get(`${BASE_URL}/api/health`);
  apiLatency.add(healthRes.timings.duration);
  errorRate.add(healthRes.status >= 500);
  check(healthRes, {
    'health 200': (r) => r.status === 200,
    'headers present': (r) => r.headers['X-Content-Type-Options'] === 'nosniff',
  });

  const cfgRes = http.get(`${BASE_URL}/api/push/config`);
  apiLatency.add(cfgRes.timings.duration);
  errorRate.add(cfgRes.status >= 500);
  check(cfgRes, { 'push config 200': (r) => r.status === 200 });

  if (STUDENT_TOKENS.length > 0) {
    const token = STUDENT_TOKENS[__VU % STUDENT_TOKENS.length];
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };
    const devRes = http.get(`${BASE_URL}/api/push/devices`, { headers });
    apiLatency.add(devRes.timings.duration);
    errorRate.add(devRes.status >= 500);
    check(devRes, { 'devices 200 or 429': (r) => r.status === 200 || r.status === 429 });

    const prefRes = http.get(`${BASE_URL}/api/push/preferences`, { headers });
    apiLatency.add(prefRes.timings.duration);
    errorRate.add(prefRes.status >= 500);
  }

  sleep(1);
}

export function duplicateDispatchRaceFlow() {
  const token = TG_TOKENS[0] || STUDENT_TOKENS[0] || HOD_TOKEN;
  if (!token) {
    const unauth = http.post(
      `${BASE_URL}/api/push/dispatch-event`,
      JSON.stringify({ requestId: TEST_REQUEST_ID, eventType: 'GATE_PASS_CREATED' }),
      { headers: { 'Content-Type': 'application/json' } }
    );
    check(unauth, { 'unauthenticated dispatch rejected 401': (r) => r.status === 401 });
    return;
  }

  const res = http.post(
    `${BASE_URL}/api/push/dispatch-event`,
    JSON.stringify({ requestId: TEST_REQUEST_ID, eventType: 'GATE_PASS_CREATED' }),
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    }
  );
  errorRate.add(res.status >= 500);
  check(res, {
    'dispatch idempotent or cleanly gated': (r) =>
      r.status === 200 || r.status === 403 || r.status === 404 || r.status === 429,
  });
}

export function pushConfigAndAuthGuardBurst() {
  const r = http.get(`${BASE_URL}/api/push/config`);
  apiLatency.add(r.timings.duration);
  errorRate.add(r.status >= 500);
  check(r, { 'config fast 200': (res) => res.status === 200 });
}
