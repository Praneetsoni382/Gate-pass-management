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

  it('enforces atomic Firestore transactions across createRequest, tgApprove, hodApprove, and expirePass without audit writes', () => {
    const passServiceText = fs.readFileSync(path.join(rootDir, 'src/services/passService.ts'), 'utf8');
    const txCalls = passServiceText.match(/await\s+runTransaction\s*\(/g) || [];
    expect(txCalls.length).toBeGreaterThanOrEqual(4);
    expect(passServiceText).toContain('dispatchNotificationReliably');
    expect(passServiceText).toContain("doc(db, PROFILES_COL, data.studentUid)");
    expect(passServiceText).toContain("doc(db, TG_DIR_COL, assignedTgUid)");
    expect(passServiceText).not.toContain('audit_expire_');
    expect(passServiceText).not.toContain('gatePassAuditEvents');
    expect(fs.existsSync(path.join(rootDir, 'src/services/auditService.ts'))).toBe(false);
    expect(fs.existsSync(path.join(rootDir, 'src/components/hod/AuditLogsView.tsx'))).toBe(false);
  });

  it('uses unbounded HOD active queue, tightened real-time listeners, paginated HOD queries, and debounced preferences', () => {
    const passServiceText = fs.readFileSync(path.join(rootDir, 'src/services/passService.ts'), 'utf8');
    const notifServiceText = fs.readFileSync(path.join(rootDir, 'src/services/notificationService.ts'), 'utf8');
    const authServiceText = fs.readFileSync(path.join(rootDir, 'src/services/authService.ts'), 'utf8');
    const guardScanServiceText = fs.readFileSync(path.join(rootDir, 'src/services/guardScanService.ts'), 'utf8');
    const pushServiceText = fs.readFileSync(path.join(rootDir, 'src/services/pushService.ts'), 'utf8');
    const inboxText = fs.readFileSync(
      path.join(rootDir, 'src/components/notifications/NotificationBellInbox.tsx'),
      'utf8'
    );

    // HOD active queue splits into bounded pending (200), recent active window (100), and recent history (25)
    expect(passServiceText).toContain("where('status', 'in', ['PENDING_TG', 'PENDING_HOD'])");
    expect(passServiceText).toContain("where('status', '==', 'APPROVED_ACTIVE')");
    expect(passServiceText).toContain("where('passActivatedAt', '>=', activeWindowStart)");
    expect(passServiceText).toContain('limit(200)');
    expect(passServiceText).toContain('limit(100)');
    expect(passServiceText).not.toContain('limit(250)');
    expect(passServiceText).toContain('limit(25)');
    expect(passServiceText).toContain('limit(30)');
    expect(passServiceText).toContain('limit(10)');
    expect(passServiceText).toContain('fetchHistoryPage(');
    expect(passServiceText).toContain('startAfter(');

    expect(notifServiceText).toContain("orderBy('createdAt', 'desc')");
    expect(notifServiceText).toContain('limit(20)');
    expect(notifServiceText).not.toContain('limit(50)');

    expect(authServiceText).not.toContain('limit(1500)');
    expect(authServiceText).toContain('getCountFromServer');
    expect(authServiceText).toContain('fetchStudentsPageForHOD(');
    expect(authServiceText).toContain('fetchTGsPageForHOD(');
    expect(authServiceText).toContain('fetchGuardsPageForHOD(');
    expect(authServiceText).toContain('limit(500)');

    // Guard verification performs read-only pass/photo checks with zero gateScans writes or HOD scan logs
    expect(guardScanServiceText).toContain("result: 'VERIFIED'");
    expect(guardScanServiceText).not.toContain('writeGateScanRecord');
    expect(guardScanServiceText).not.toContain('fetchRecentGateScansForHOD');
    expect(guardScanServiceText).not.toContain('gateScans');
    expect(fs.existsSync(path.join(rootDir, 'src/components/hod/GateScansView.tsx'))).toBe(false);

    // 24h client push token registration cache & debounced notification preferences
    expect(pushServiceText).toContain('24 * 60 * 60 * 1000');
    expect(pushServiceText).toContain('PUSH_REG_CACHE_PREFIX');
    expect(inboxText).toContain('2200');
  });

  it('uses event-driven next-expiry timer, visibilitychange pause/resume, role stagger + jitter, and resource-exhausted handler', () => {
    const appText = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
    expect(appText).toContain('crypto.getRandomValues');
    expect(appText).toContain('getNextExpiryTriggerDelayMs');
    expect(appText).toContain('reconcileExpiredPasses');
    expect(appText).toContain('visibilitychange');
    expect(appText).toContain('reconcileInFlightRef');
    expect(appText).toContain('subscribeResourceExhausted');
    expect(appText).toContain('Service is busy, try again later.');
    expect(appText).not.toContain('setInterval(checkExpiry, 4000)');
  });

  it('uses shared Firestore rate limits with TTL expiresAt, strict config checks, and retry-safe idempotency on backend endpoints', () => {
    const adminFirebaseText = fs.readFileSync(path.join(rootDir, 'server/adminFirebase.ts'), 'utf8');
    const pushServiceText = fs.readFileSync(path.join(rootDir, 'server/pushService.ts'), 'utf8');
    const recoveryText = fs.readFileSync(path.join(rootDir, 'server/recoveryService.ts'), 'utf8');

    expect(adminFirebaseText).toContain('expiresAt: Timestamp.fromMillis(');
    expect(pushServiceText).toContain('enforceSharedRateLimit');
    expect(pushServiceText).toContain("'PUSH_REGISTER'");
    expect(pushServiceText).toContain("'PUSH_DISPATCH'");
    expect(pushServiceText).toContain('dispatchLimit');
    expect(pushServiceText).toContain('deliveryState');
    expect(pushServiceText).toContain('deliveredDeviceIds');
    expect(pushServiceText).toContain('expiresAt: Timestamp.fromMillis(');

    expect(recoveryText).toContain("'/api/server-time'");
    expect(recoveryText).toContain("'FORGOT_PASSWORD_IP'");
    expect(recoveryText).toContain("'PROFILE_VERIFY_IP'");
    expect(recoveryText).toContain("'CONFIRM_LINK_RESET'");
    expect(recoveryText).toContain("'CONFIRM_RESET'");
    expect(recoveryText).toContain("'PURGE_USER'");
    expect(recoveryText).toContain("'PROVISION_CHUNK'");
    expect(recoveryText).toContain('MISSING_PROFILE_VERIFY_SECRET');
    expect(recoveryText).toContain('MISSING_APP_BASE_URL');
    expect(recoveryText).toContain('Timestamp.fromMillis(');
    expect(recoveryText).not.toContain('sistec-gatepass-profile-verify-fallback');
    expect(recoveryText).not.toContain('gatePassAuditEvents');
  });
});
