import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApiApp } from '../server/recoveryService';
import {
  buildGatePassNotificationCopy,
  isValidSafeInternalUrl,
  validateDispatchRequestEligibility,
} from '../server/pushService';

describe('API Security Regression Suite (Express App Boundaries)', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    const app = createApiApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (!server) return;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('sets strict HTTP security headers and Cache-Control: no-store without leaking X-Powered-By', async () => {
    const resp = await fetch(`${baseUrl}/api/health`);
    expect(resp.status).toBe(200);
    expect(resp.headers.get('x-powered-by')).toBeNull();
    expect(resp.headers.get('x-content-type-options')).toBe('nosniff');
    expect(resp.headers.get('x-frame-options')).toBe('DENY');
    expect(resp.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(resp.headers.get('permissions-policy')).toBe('camera=(self), microphone=(), geolocation=()');
    expect(resp.headers.get('cache-control')).toBe('no-store');
    const json = (await resp.json()) as { ok: boolean };
    expect(json.ok).toBe(true);
  });

  it('returns clean 400 on malformed JSON and 413 on oversized >64KB JSON payloads (never 500)', async () => {
    const badJsonResp = await fetch(`${baseUrl}/api/recovery/verify-profile-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"token": "unclosed',
    });
    expect(badJsonResp.status).toBe(400);
    const badJsonBody = (await badJsonResp.json()) as { code?: string; error?: string };
    expect(badJsonBody.code).toBe('MALFORMED_JSON');

    const hugePayload = JSON.stringify({ padding: 'A'.repeat(90 * 1024) });
    const tooBigResp = await fetch(`${baseUrl}/api/push/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugePayload,
    });
    expect(tooBigResp.status).toBe(413);
    const tooBigBody = (await tooBigResp.json()) as { code?: string; error?: string };
    expect(tooBigBody.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('rejects unauthenticated callers on protected push and purge endpoints', async () => {
    const protectedEndpoints: Array<{ method: string; path: string; body?: unknown }> = [
      { method: 'POST', path: '/api/push/register', body: { deviceId: 'dev_1234', fcmToken: 'x'.repeat(30) } },
      { method: 'GET', path: '/api/push/devices' },
      { method: 'PATCH', path: '/api/push/devices/dev_1234', body: { isActive: false } },
      { method: 'DELETE', path: '/api/push/devices/dev_1234' },
      { method: 'GET', path: '/api/push/preferences' },
      { method: 'PATCH', path: '/api/push/preferences', body: { pushEnabled: false } },
      { method: 'POST', path: '/api/push/test', body: {} },
      { method: 'POST', path: '/api/push/dispatch-event', body: { requestId: 'GP2026-AAAA1111', eventType: 'GATE_PASS_CREATED' } },
      { method: 'POST', path: '/api/recovery/purge-auth-user', body: { targetUid: 'stu_1', expectedRole: 'STUDENT' } },
      { method: 'POST', path: '/api/recovery/purge-batch-auth-users', body: { batchId: 'batch_2025_29', studentUids: ['stu_1'] } },
      { method: 'POST', path: '/api/recovery/provision-roster-chunk', body: { role: 'TG', rows: [] } },
      { method: 'POST', path: '/api/requests/tg-reject', body: { requestId: 'GP2026-AAAA1111' } },
    ];

    for (const ep of protectedEndpoints) {
      const resp = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: ep.body ? { 'Content-Type': 'application/json' } : undefined,
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      expect(resp.status).toBe(401);
    }
  });

  it('returns 503 when PROFILE_VERIFY_SECRET is unset and rejects tampered/forged HMAC tokens when configured', async () => {
    const prevSecret = process.env.PROFILE_VERIFY_SECRET;
    try {
      const forgedPayload = Buffer.from(
        JSON.stringify({
          uid: 'stu_victim',
          email: 'victim@gmail.com',
          exp: Date.now() + 60_000,
          nonce: crypto.randomBytes(8).toString('hex'),
        }),
        'utf8'
      ).toString('base64url');
      const forgedSig = crypto
        .createHmac('sha256', 'wrong-forged-secret')
        .update(forgedPayload)
        .digest('base64url');

      delete process.env.PROFILE_VERIFY_SECRET;
      const missingSecretResp = await fetch(`${baseUrl}/api/recovery/verify-profile-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: `${forgedPayload}.${forgedSig}`,
          uid: 'stu_victim',
          recoveryEmail: 'victim@gmail.com',
        }),
      });
      expect(missingSecretResp.status).toBe(503);
      const missingSecretJson = (await missingSecretResp.json()) as { code?: string };
      expect(missingSecretJson.code).toBe('MISSING_PROFILE_VERIFY_SECRET');

      process.env.PROFILE_VERIFY_SECRET = 'unit-test-hmac-secret-0123456789abcdef';

      const resp = await fetch(`${baseUrl}/api/recovery/verify-profile-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: `${forgedPayload}.${forgedSig}`,
          uid: 'stu_victim',
          recoveryEmail: 'victim@gmail.com',
        }),
      });
      expect(resp.status).toBe(400);

      const extraFieldResp = await fetch(`${baseUrl}/api/recovery/verify-profile-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: `${forgedPayload}.${forgedSig}`,
          adminOverride: true,
        }),
      });
      expect(extraFieldResp.status).toBe(400);
    } finally {
      if (prevSecret === undefined) delete process.env.PROFILE_VERIFY_SECRET;
      else process.env.PROFILE_VERIFY_SECRET = prevSecret;
    }
  });

  it('requires APP_BASE_URL for email verification link endpoints without host/origin fallback', async () => {
    const prevBrevo = process.env.BREVO_API_KEY;
    const prevSender = process.env.EMAIL_FROM;
    const prevSecret = process.env.PROFILE_VERIFY_SECRET;
    const prevBase = process.env.APP_BASE_URL;

    try {
      process.env.BREVO_API_KEY = 'xkeysib-test-placeholder';
      process.env.EMAIL_FROM = 'noreply@example.com';
      process.env.PROFILE_VERIFY_SECRET = 'unit-test-hmac-secret-0123456789abcdef';
      delete process.env.APP_BASE_URL;

      const resp = await fetch(`${baseUrl}/api/recovery/send-profile-verification`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil-attacker.example.com',
        },
        body: JSON.stringify({
          recoveryEmail: 'student@gmail.com',
          uid: 'stu_1',
        }),
      });
      expect(resp.status).toBe(503);
      const body = (await resp.json()) as { code?: string };
      expect(body.code).toBe('MISSING_APP_BASE_URL');
    } finally {
      if (prevBrevo === undefined) delete process.env.BREVO_API_KEY;
      else process.env.BREVO_API_KEY = prevBrevo;
      if (prevSender === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = prevSender;
      if (prevSecret === undefined) delete process.env.PROFILE_VERIFY_SECRET;
      else process.env.PROFILE_VERIFY_SECRET = prevSecret;
      if (prevBase === undefined) delete process.env.APP_BASE_URL;
      else process.env.APP_BASE_URL = prevBase;
    }
  });

  it('never leaks private keys, admin SDK secrets, or raw stack traces on /api/push/config or /api/recovery/status', async () => {
    const [configResp, statusResp] = await Promise.all([
      fetch(`${baseUrl}/api/push/config`),
      fetch(`${baseUrl}/api/recovery/status`),
    ]);
    expect(configResp.status).toBe(200);
    expect(statusResp.status).toBe(200);
    const configText = await configResp.text();
    const statusText = await statusResp.text();
    for (const txt of [configText, statusText]) {
      expect(txt).not.toContain('-----BEGIN');
      expect(txt).not.toContain('xkeysib-');
      expect(txt).not.toContain('private_key');
      expect(txt).not.toContain('node_modules/');
    }
    const statusJson = JSON.parse(statusText) as {
      hmacSecretConfigured?: boolean;
      appBaseUrlConfigured?: boolean;
      missingConfig?: string[];
    };
    expect(typeof statusJson.hmacSecretConfigured).toBe('boolean');
    expect(typeof statusJson.appBaseUrlConfigured).toBe('boolean');
    expect(Array.isArray(statusJson.missingConfig)).toBe(true);
  });

  it('checks account/HOD existence before writing recoveryRateLimits and raises forgot IP limit to 60', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const recoverySrc = fs.readFileSync(
      path.join(process.cwd(), 'server/recoveryService.ts'),
      'utf8'
    );

    expect(recoverySrc).toContain('checkSlidingWindowMemoryLimit(`hod_forgot_ip:${clientIp}`, 60)');
    expect(recoverySrc).toContain('checkSlidingWindowMemoryLimit(`forgot_ip:${clientIp}`, 60)');

    // Ensure resolveAuthoritativeHod runs before enforceFirestoreRateLimit in /hod-forgot-password
    const hodIdx = recoverySrc.indexOf("router.post('/hod-forgot-password'");
    const resolveIdx = recoverySrc.indexOf('const hod = await resolveAuthoritativeHod(adminRes.db);', hodIdx);
    const hodLimitIdx = recoverySrc.indexOf('hod_forgot_ip_${clientIp}', hodIdx);
    expect(hodIdx).toBeGreaterThan(-1);
    expect(resolveIdx).toBeGreaterThan(hodIdx);
    expect(hodLimitIdx).toBeGreaterThan(resolveIdx);

    // Ensure users lookup + role check runs before enforceFirestoreRateLimit in /forgot-password
    const forgotIdx = recoverySrc.indexOf("router.post('/forgot-password'");
    const roleCheckIdx = recoverySrc.indexOf("if (role !== 'STUDENT' && role !== 'TG')", forgotIdx);
    const forgotLimitIdx = recoverySrc.indexOf('forgot_ip_${clientIp}', forgotIdx);
    expect(forgotIdx).toBeGreaterThan(-1);
    expect(roleCheckIdx).toBeGreaterThan(forgotIdx);
    expect(forgotLimitIdx).toBeGreaterThan(roleCheckIdx);
  });

  it('blocks arbitrary notification recipient hijacking, wrong transition states, and unsafe URL schemes', () => {
    const reqPendingTg = {
      id: 'GP2026-1A2B3C4D',
      gatePassNo: 'GP2026-1A2B3C4D',
      studentUid: 'stu_1',
      studentName: 'Aarav Patel',
      branch: 'CSE',
      academicBatch: '2025-29',
      reason: 'Medical checkup with family',
      status: 'PENDING_TG',
      tgUid: 'tg_assigned',
      tgName: 'Prof. Sharma',
    };

    // Student cannot pretend pass is HOD_APPROVED
    expect(
      validateDispatchRequestEligibility({
        eventType: 'HOD_APPROVED',
        callerUid: 'stu_1',
        callerRole: 'STUDENT',
        callerStatus: 'ACTIVE',
        isAuthoritativeHod: false,
        reqData: { ...reqPendingTg, status: 'APPROVED_ACTIVE', tgDecision: 'APPROVED', hodDecision: 'APPROVED' },
      }).allowed
    ).toBe(false);

    // Disabled TG cannot dispatch TG_APPROVED
    expect(
      validateDispatchRequestEligibility({
        eventType: 'TG_APPROVED',
        callerUid: 'tg_assigned',
        callerRole: 'TG',
        callerStatus: 'DISABLED',
        isAuthoritativeHod: false,
        reqData: { ...reqPendingTg, status: 'PENDING_HOD', tgDecision: 'APPROVED' },
      }).allowed
    ).toBe(false);

    // Non-authoritative HOD cannot trigger HOD_APPROVED
    expect(
      validateDispatchRequestEligibility({
        eventType: 'HOD_APPROVED',
        callerUid: 'fake_hod',
        callerRole: 'HOD',
        callerStatus: 'ACTIVE',
        isAuthoritativeHod: false,
        reqData: { ...reqPendingTg, status: 'APPROVED_ACTIVE', tgDecision: 'APPROVED', hodDecision: 'APPROVED' },
      }).allowed
    ).toBe(false);

    // Authoritative HOD CAN dispatch HOD_APPROVED when hodOverride === true (without tgDecision)
    expect(
      validateDispatchRequestEligibility({
        eventType: 'HOD_APPROVED',
        callerUid: 'real_hod',
        callerRole: 'HOD',
        callerStatus: 'ACTIVE',
        isAuthoritativeHod: true,
        reqData: {
          ...reqPendingTg,
          status: 'APPROVED_ACTIVE',
          hodDecision: 'APPROVED',
          hodOverride: true,
        },
      }).allowed
    ).toBe(true);

    // Non-override APPROVED_ACTIVE without tgDecision === 'APPROVED' is rejected
    expect(
      validateDispatchRequestEligibility({
        eventType: 'HOD_APPROVED',
        callerUid: 'real_hod',
        callerRole: 'HOD',
        callerStatus: 'ACTIVE',
        isAuthoritativeHod: true,
        reqData: {
          ...reqPendingTg,
          status: 'APPROVED_ACTIVE',
          hodDecision: 'APPROVED',
        },
      }).allowed
    ).toBe(false);

    // Override does NOT unlock TG_APPROVED
    expect(
      validateDispatchRequestEligibility({
        eventType: 'TG_APPROVED',
        callerUid: 'tg_assigned',
        callerRole: 'TG',
        callerStatus: 'ACTIVE',
        isAuthoritativeHod: false,
        reqData: {
          ...reqPendingTg,
          status: 'APPROVED_ACTIVE',
          hodDecision: 'APPROVED',
          hodOverride: true,
        },
      }).allowed
    ).toBe(false);

    const copy = buildGatePassNotificationCopy('GATE_PASS_CREATED', reqPendingTg);
    expect(isValidSafeInternalUrl(copy.safeInternalUrl)).toBe(true);
    expect(isValidSafeInternalUrl('https://evil.test/steal')).toBe(false);
    expect(isValidSafeInternalUrl('javascript:fetch(1)')).toBe(false);
    expect(isValidSafeInternalUrl('/\\evil.com')).toBe(false);
  });
});
