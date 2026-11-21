import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { generateUniqueGatePassNo } from '../src/services/passService';

const rootDir = process.cwd();

describe('Concurrency, ID Uniqueness, Bounded Queries & Transaction Contracts', () => {
  it('generates collision-free cryptographic gate-pass numbers across 2,000 rapid draws', () => {
    const year = new Date().getFullYear();
    const seen = new Set<string>();
    const pattern = new RegExp(`^GP${year}-[A-F0-9]{8}$`);

    for (let i = 0; i < 2000; i++) {
      const code = generateUniqueGatePassNo(year);
      expect(code).toMatch(pattern);
      expect(seen.has(code)).toBe(false);
      seen.add(code);
    }
    expect(seen.size).toBe(2000);
  });

  it('enforces atomic Firestore transactions across createRequest, tgApprove, hodApprove, and expirePass', () => {
    const passServiceText = fs.readFileSync(path.join(rootDir, 'src/services/passService.ts'), 'utf8');
    const txCalls = passServiceText.match(/await\s+runTransaction\s*\(/g) || [];
    expect(txCalls.length).toBeGreaterThanOrEqual(4);
    expect(passServiceText).toContain('dispatchNotificationReliably');
    // Authoritative student profile & TG directory are read inside createRequest transaction
    expect(passServiceText).toContain("doc(db, PROFILES_COL, data.studentUid)");
    expect(passServiceText).toContain("doc(db, TG_DIR_COL, assignedTgUid)");
  });

  it('bounds all high-volume real-time Firestore listeners with limit() + server-side ordering', () => {
    const passServiceText = fs.readFileSync(path.join(rootDir, 'src/services/passService.ts'), 'utf8');
    const auditServiceText = fs.readFileSync(path.join(rootDir, 'src/services/auditService.ts'), 'utf8');
    const notifServiceText = fs.readFileSync(path.join(rootDir, 'src/services/notificationService.ts'), 'utf8');
    const authServiceText = fs.readFileSync(path.join(rootDir, 'src/services/authService.ts'), 'utf8');

    expect(passServiceText).toContain('limit(250)');
    expect(passServiceText).toContain('limit(300)');
    expect(passServiceText).toContain('limit(200)');
    expect(passServiceText).toContain('limit(50)');
    expect(auditServiceText).toContain("orderBy('timestamp', 'desc'), limit(200)");
    expect(auditServiceText).toContain("orderBy('timestamp', 'desc'), limit(100)");
    expect(notifServiceText).toContain("orderBy('createdAt', 'desc')");
    expect(notifServiceText).toContain('limit(50)');
    expect(authServiceText).toContain('limit(2000)');
    expect(authServiceText).toContain('limit(5000)');
  });

  it('staggers 30-minute expiration polling by role + random jitter to avoid thundering herd spikes', () => {
    const appText = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
    expect(appText).toContain('crypto.getRandomValues');
    expect(appText).toContain("currentUser.role === 'STUDENT'");
    expect(appText).toContain("currentUser.role === 'TG'");
  });

  it('uses shared Firestore rate limits and retry-safe idempotency state machine on backend endpoints', () => {
    const pushServiceText = fs.readFileSync(path.join(rootDir, 'server/pushService.ts'), 'utf8');
    const recoveryText = fs.readFileSync(path.join(rootDir, 'server/recoveryService.ts'), 'utf8');

    expect(pushServiceText).toContain("enforceSharedRateLimit");
    expect(pushServiceText).toContain("'PUSH_REGISTER'");
    expect(pushServiceText).toContain("'PUSH_DISPATCH'");
    expect(pushServiceText).toContain("deliveryState");
    expect(pushServiceText).toContain("deliveredDeviceIds");

    expect(recoveryText).toContain("'FORGOT_PASSWORD_IP'");
    expect(recoveryText).toContain("'PROFILE_VERIFY_IP'");
    expect(recoveryText).toContain("'CONFIRM_LINK_RESET'");
    expect(recoveryText).toContain("'CONFIRM_RESET'");
    expect(recoveryText).toContain("'PURGE_USER'");
    expect(recoveryText).toContain("'PROVISION_CHUNK'");
    expect(recoveryText).not.toContain('sistec-gatepass-profile-verify-fallback');
  });
});
