import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import {
  studentRequestSchema,
  studentProfileSchema,
  tgProfileSchema,
  changePasswordSchema,
} from './src/types';
import {
  generateStudentLoginId,
  generateTGLoginId,
  generateTemporaryPassword,
  makeSafeDocId,
} from './src/utils/idGenerator';
import { formatCountdown, getRemainingSeconds } from './src/utils/date';
import { excelService } from './src/services/excelService';

const rootDir = process.cwd();
const rulesText = fs.readFileSync(path.join(rootDir, 'firestore.rules'), 'utf8');
const blueprint = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'firebase-blueprint.json'), 'utf8')
);
const appletConfig = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'firebase-applet-config.json'), 'utf8')
);
const firebaserc = JSON.parse(fs.readFileSync(path.join(rootDir, '.firebaserc'), 'utf8'));
const firebaseJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'firebase.json'), 'utf8'));

function walkFiles(dir: string, exts: RegExp): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(full, exts));
    else if (exts.test(entry.name)) results.push(full);
  }
  return results;
}

describe('1. Firebase Project Identity, Email/Password Isolation & Secret Hygiene', () => {
  it('connects strictly to ai-studio-project-gatepass in asia-south1', () => {
    expect(appletConfig.projectId).toBe('ai-studio-project-gatepass');
    expect(appletConfig.messagingSenderId).toBe('443360314362');
    expect(appletConfig.firestoreDatabaseId).toBe(
      'ai-studio-gatepassmanageme-7a072f0f-ab23-4b32-8495-2f0917393bf8'
    );
    expect(firebaserc.projects.default).toBe('ai-studio-project-gatepass');
    expect(firebaseJson.firestore.location).toBe('asia-south1');
    expect(firebaseJson.firestore.database).toBe(appletConfig.firestoreDatabaseId);
  });

  it('has permanently removed Google Sign-In, legacy project refs, localStorage, and 6-digit OTP logic from src/ & server/', () => {
    const srcFiles = walkFiles(path.join(rootDir, 'src'), /\.(ts|tsx)$/);
    for (const file of srcFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('sistec-gatepass-9481');
      expect(content).not.toContain('localStorage');
      expect(content).not.toContain('GoogleAuthProvider');
      expect(content).not.toContain('signInWithPopup');
      expect(content).not.toContain('loginWithGoogle');
      expect(content).not.toContain('otpCodeSchema');
      expect(content).not.toContain('Send 6-Digit Code');
      expect(content).not.toContain('requestRecoveryVerification');
      expect(content.toLowerCase()).not.toContain('pranjali');
    }
    const serverRecoveryText = fs.readFileSync(
      path.join(rootDir, 'server/recoveryService.ts'),
      'utf8'
    );
    expect(serverRecoveryText).not.toContain('recoveryVerificationTokens');
    expect(serverRecoveryText).not.toContain('request-verification');
    expect(serverRecoveryText).not.toContain('verify-and-finalize');
    expect(rulesText.toLowerCase()).not.toContain('pranjali');

    const firebaseText = fs.readFileSync(path.join(rootDir, 'src/firebase.ts'), 'utf8');
    const authServiceText = fs.readFileSync(
      path.join(rootDir, 'src/services/authService.ts'),
      'utf8'
    );
    expect(firebaseText).toContain('getRecoveryAuth');
    expect(firebaseText).toContain('inMemoryPersistence');
    expect(authServiceText).toContain('sendSignInLinkToEmail');
    expect(authServiceText).toContain('signInWithEmailLink');
    expect(authServiceText).toContain('deleteUser');
  });
});

describe('2. Firestore Rules Security Contract & Onboarding Gates', () => {
  it('enforces global default-deny, strict Email/Password provider, and fixed HOD identity', () => {
    expect(rulesText).toMatch(/match \/\{document=\*\*\}[\s\S]*allow read, write: if false;/);
    expect(rulesText).toContain("request.auth.token.firebase.sign_in_provider == 'password'");
    expect(rulesText).toContain("request.auth.token.email == 'praneetsoni20480@gmail.com'");
  });

  it('prevents self-role escalation, public signup, and password/profile gate bypass', () => {
    expect(rulesText).toContain('incoming().role == existing().role');
    expect(rulesText).toContain('incoming().loginId == existing().loginId');
    expect(rulesText).toContain('incoming().accountStatus == existing().accountStatus');
    expect(rulesText).toContain("incoming().role in ['TG', 'STUDENT']");
    expect(rulesText).toContain('getUserData().mustChangePassword == false');
    expect(rulesText).toContain('getUserData().profileCompleted == true');
    expect(rulesText).toContain('isCompletedTG()');
    expect(rulesText).toContain('isCompletedStudent()');
    expect(rulesText).toContain("!data.recoveryEmail.matches('.*@(sistec|tg)\\\\.com$')");
  });

  it('isolates PII in studentProfiles/tgProfiles away from blanket reads', () => {
    expect(rulesText).toMatch(/match \/studentProfiles\/\{uid\}[\s\S]*allow get: if isSignedIn\(\)/);
    expect(rulesText).toContain('existing().assignedTgUid == request.auth.uid');
    expect(rulesText).toMatch(
      /match \/tgProfiles\/\{uid\}[\s\S]*allow get: if isSignedIn\(\) && isValidId\(uid\) && \(request\.auth\.uid == uid \|\| isHOD\(\)\)/
    );
    expect(rulesText).toMatch(
      /match \/tgProfiles\/\{uid\}[\s\S]*allow list: if isSignedIn\(\) && \(existing\(\)\.uid == request\.auth\.uid \|\| isHOD\(\)\)/
    );
    expect(rulesText).not.toContain('&& existing().uid is string');
  });

  it('enforces atomic one-request lock and server-authoritative 30-minute pass expiry', () => {
    expect(rulesText).toContain(
      'existsAfter(/databases/$(database)/documents/studentRequestLocks/$(request.auth.uid))'
    );
    expect(rulesText).toContain(
      'existsAfter(/databases/$(database)/documents/gatePassRequests/$(incoming().activeRequestId))'
    );
    expect(rulesText).toContain('incoming().passActivatedAt == request.time');
    expect(rulesText).toContain(
      "request.time >= existing().passActivatedAt + duration.value(30, 'm')"
    );
  });

  it('enforces strict state machine, ghost-field prevention (hasOnly), and global default-deny audit removal', () => {
    expect(rulesText).toContain('data.keys().hasOnly([');
    expect(rulesText).toContain("incoming().status in ['PENDING', 'CLAIMED']");
    expect(rulesText).toContain("incoming().status == 'PENDING_TG'");
    expect(rulesText).toContain("incoming().status == 'PENDING_HOD'");
    expect(rulesText).toContain("incoming().status == 'APPROVED_ACTIVE'");
    expect(rulesText).toContain("incoming().status == 'EXPIRED'");
    expect(rulesText).toContain('match /{document=**}');
    expect(rulesText).not.toContain('match /gatePassAuditEvents/');
    expect(rulesText).not.toContain('match /gateScans/');
  });

  it('covers all 16 blueprint Firestore collections inside firestore.rules, removes audit/scan collections, and hardens notifications/preferences', () => {
    const collections = Object.keys(blueprint.firestore).map((p) => p.split('/')[1]);
    expect(collections.length).toBe(16);
    expect(collections).toContain('studentPhotoVersions');
    expect(collections).not.toContain('gateScans');
    expect(collections).not.toContain('gatePassAuditEvents');
    expect(blueprint.entities.AuditEvent).toBeUndefined();
    expect(blueprint.entities.GateScan).toBeUndefined();
    for (const col of collections) {
      expect(rulesText).toContain(`match /${col}/`);
    }
    expect(rulesText).not.toContain('recoveryVerificationTokens');

    // Global default-deny covers removed audit/scan paths; enforce existing().read == false and 2s preference cooldown
    expect(rulesText).not.toContain('isValidAuditEvent');
    expect(rulesText).not.toContain('isValidAuditActionForRole');
    expect(rulesText).not.toContain('isValidGateScan');
    expect(rulesText).toMatch(
      /match \/notifications\/\{notificationId\}[\s\S]*existing\(\)\.read == false/
    );
    expect(rulesText).toMatch(
      /match \/notificationPreferences\/\{uid\}[\s\S]*request\.time >= existing\(\)\.updatedAt \+ duration\.value\(2, 's'\)/
    );

    const indexesConfig = JSON.parse(
      fs.readFileSync(path.join(rootDir, 'firestore.indexes.json'), 'utf8')
    );
    expect(Array.isArray(indexesConfig.fieldOverrides)).toBe(true);
    const paths = (indexesConfig.fieldOverrides as Array<{ collectionGroup: string; fieldPath: string }>).map(
      (o) => `${o.collectionGroup}.${o.fieldPath}`
    );
    expect(paths).toContain('studentPhotoVersions.photoData');
    expect(paths).toContain('studentProfiles.photoUrl');
    expect(paths).toContain('gatePassRequests.photoUrl');
  });
});

describe('3. Client Zod Schema Validation', () => {
  it('rejects short/empty or oversized gate pass reasons', () => {
    expect(studentRequestSchema.safeParse({ reason: 'ok' }).success).toBe(false);
    expect(studentRequestSchema.safeParse({ reason: 'x'.repeat(251) }).success).toBe(false);
    expect(
      studentRequestSchema.safeParse({ reason: 'Medical checkup at nearby clinic with parent' })
        .success
    ).toBe(true);
  });

  it('enforces 10-digit Indian phone numbers and required fields on Student profiles', () => {
    const valid = {
      fullName: 'Aarav Patel',
      contactNumber: '9876543210',
      parentContact: '9876543211',
      branch: 'Computer Science & Engineering',
      batchId: 'batch_2025_29',
      assignedTgUid: 'tg_uid_123',
    };
    expect(studentProfileSchema.safeParse(valid).success).toBe(true);
    expect(studentProfileSchema.safeParse({ ...valid, contactNumber: '12345' }).success).toBe(false);
    expect(studentProfileSchema.safeParse({ ...valid, parentContact: '12345' }).success).toBe(false);
  });

  it('validates TG profile and enforces strong password complexity', () => {
    expect(
      tgProfileSchema.safeParse({
        fullName: 'Prof. Sharma',
        contactNumber: '9826012345',
      }).success
    ).toBe(true);

    expect(
      tgProfileSchema.safeParse({
        fullName: 'Prof. Sharma',
        contactNumber: '12345',
      }).success
    ).toBe(false);

    expect(
      changePasswordSchema.safeParse({
        newPassword: 'weak',
        confirmPassword: 'weak',
      }).success
    ).toBe(false);
  });
});

describe('4. ID Generation (4-char suffix), Date Countdown & Strict Excel Roster Parsing', () => {
  it('generates unique 4-char institutional IDs, strong temp passwords, and safe doc IDs', () => {
    for (let i = 0; i < 10; i++) {
      const pw = generateTemporaryPassword();
      expect(
        changePasswordSchema.safeParse({ newPassword: pw, confirmPassword: pw }).success
      ).toBe(true);
    }
    expect(generateStudentLoginId('Aarav Patel')).toMatch(/^aaravpatel[a-z0-9]{4}@sistec\.com$/);
    expect(generateTGLoginId('Dr. Neha Verma')).toMatch(/^drnehaverma[a-z0-9]{4}@tg\.com$/);
    expect(makeSafeDocId('inv', 'User@Example.COM!')).toMatch(/^[a-zA-Z0-9_-]+$/);
  });

  it('computes countdown timers accurately', () => {
    const future = Date.now() + 90_000;
    const rem = getRemainingSeconds(future);
    expect(rem).toBeGreaterThanOrEqual(88);
    expect(rem).toBeLessThanOrEqual(90);
    expect(formatCountdown(125)).toBe('02:05');
    expect(formatCountdown(0)).toBe('00:00');
  });

  it('parses Student Excel with Student Name + Branch, keeps same-name students valid, and generates unique login IDs', async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['Student Name', 'Branch', 'Personal Email', 'Favorite Color'],
      ['Riya Sharma', 'CSE', 'ignored@example.com', 'Blue'],
      ['Riya Sharma', 'CSE', 'duplicate@example.com', 'Red'],
      ['Existing Student', 'CSE', 'ignored2@example.com', 'Yellow'],
      ['', 'ECE', '', 'Green'],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Students');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const result = await excelService.parseStudentExcel(
      buf,
      '2025 – 29',
      new Set(),
      new Set(['existing student|cse|2025 – 29'])
    );
    expect(result.summary.totalRows).toBe(4);
    expect(result.summary.validRows).toBe(3);
    expect(result.summary.duplicatesSkipped).toBe(0);
    expect(result.summary.invalidRows).toBe(1); // Only blank-name row is invalid
    expect(result.rows[0].isValid).toBe(true);
    expect(result.rows[0].isDuplicate).toBe(false);
    expect(result.rows[0].loginId).toMatch(/^riyasharma[a-z0-9]{4}@sistec\.com$/);
    expect(result.rows[1].isValid).toBe(true);
    expect(result.rows[1].isDuplicate).toBe(false);
    expect(result.rows[1].loginId).toMatch(/^riyasharma[a-z0-9]{4}@sistec\.com$/);
    expect(result.rows[1].loginId).not.toBe(result.rows[0].loginId);
    expect(result.rows[2].isValid).toBe(true);
    expect(result.rows[2].isDuplicate).toBe(false);
    expect(result.rows[2].loginId).toMatch(/^existingstud[a-z0-9]{4}@sistec\.com$/);
    expect(result.rows[3].isValid).toBe(false);
    expect(
      changePasswordSchema.safeParse({
        newPassword: result.rows[0].temporaryPassword,
        confirmPassword: result.rows[0].temporaryPassword,
      }).success
    ).toBe(true);
    expect(
      changePasswordSchema.safeParse({
        newPassword: result.rows[1].temporaryPassword,
        confirmPassword: result.rows[1].temporaryPassword,
      }).success
    ).toBe(true);
  });

  it('generates distinct login IDs across 50 identically named students without collisions', async () => {
    const wb = XLSX.utils.book_new();
    const aoa: string[][] = [['Student Name', 'Branch']];
    for (let i = 0; i < 50; i++) {
      aoa.push(['Aarav Patel', 'CSE']);
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    XLSX.utils.book_append_sheet(wb, ws, 'SameNames');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const existing = new Set(['aaravpatel0000@sistec.com']);
    const result = await excelService.parseStudentExcel(buf, '2025-29', existing);

    expect(result.summary.totalRows).toBe(50);
    expect(result.summary.validRows).toBe(50);
    expect(result.summary.invalidRows).toBe(0);
    expect(result.summary.duplicatesSkipped).toBe(0);

    const uniqueIds = new Set(result.rows.map((r) => r.loginId));
    expect(uniqueIds.size).toBe(50);
    expect(uniqueIds.has('aaravpatel0000@sistec.com')).toBe(false);
    for (const row of result.rows) {
      expect(row.loginId).toMatch(/^aaravpatel[a-z0-9]{4,6}@sistec\.com$/);
    }
  });

  it('parses TG Excel with TG Name, ignores extra columns, and detects existing TG duplicates', async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['TG Name', 'Department', 'Notes'],
      ['Prof. Arvind Kumar', 'CSE', 'Senior TG'],
      ['Prof. Existing TG', 'IT', 'Already imported'],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'TGs');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const result = await excelService.parseTGExcel(
      buf,
      new Set(),
      new Set(['prof. existing tg'])
    );
    expect(result.summary.totalRows).toBe(2);
    expect(result.summary.validRows).toBe(1);
    expect(result.summary.duplicatesSkipped).toBe(1);
    expect(result.rows[0].loginId).toMatch(/^profarvindku[a-z0-9]{4}@tg\.com$/);
    expect(result.rows[1].isDuplicate).toBe(true);
    expect(result.rows[1].isValid).toBe(false);
  });

  it('matches flexible student header aliases (Full Name, Department Name, Programme)', async () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['Full Name', 'Department Name', 'Roll No'],
      ['Karan Verma', 'Artificial Intelligence', '0187CS251001'],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Roster');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const result = await excelService.parseStudentExcel(
      buf,
      '2025-29',
      new Set(),
      new Set()
    );
    expect(result.summary.validRows).toBe(1);
    expect(result.summary.detectedNameCol).toBe('Full Name');
    expect(result.summary.detectedBranchCol).toBe('Department Name');
    expect(result.rows[0].branch).toBe('Artificial Intelligence');
    expect(result.rows[0].batchName).toBe('2025-29');
  });
});

describe('5. Permanent Removal of Rejection Workflow & Lock Preservation', () => {
  it('blocks new TG/HOD rejection transitions in firestore.rules while preserving historical read schemas', () => {
    expect(rulesText).not.toContain('Action: TG Reject');
    expect(rulesText).not.toContain('Action: HOD Reject');
    expect(rulesText).not.toContain("incoming().status == 'REJECTED_TG'");
    expect(rulesText).not.toContain("incoming().status == 'REJECTED_HOD'");
    expect(rulesText).toContain(
      "data.status in ['PENDING_TG', 'PENDING_HOD', 'APPROVED_ACTIVE', 'REJECTED_TG', 'REJECTED_HOD', 'EXPIRED']"
    );
    // Unresolved request locks may only be deleted after APPROVED_ACTIVE + 30m
    expect(rulesText).toMatch(
      /match \/studentRequestLocks\/\{uid\}[\s\S]*allow delete:[\s\S]*existing\(\)\.status == 'APPROVED_ACTIVE'/
    );
  });

  it('keeps client-side REJECTED_* status writes removed while routing tgReject through the server purge endpoint', () => {
    const passServiceText = fs.readFileSync(path.join(rootDir, 'src/services/passService.ts'), 'utf8');
    expect(passServiceText).toContain('async tgReject(');
    expect(passServiceText).toContain('/api/requests/tg-reject');
    expect(passServiceText).not.toContain('async hodReject(');
    expect(passServiceText).not.toContain('REJECTED_TG');
    expect(passServiceText).not.toContain('REJECTED_HOD');

    const appText = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
    expect(appText).not.toContain('openRejectModal');
    expect(appText).not.toContain('submitRejectModal');
    expect(appText).not.toContain('Reject Gate Pass');

    const tgShellText = fs.readFileSync(
      path.join(rootDir, 'src/components/tg/TgDashboardShell.tsx'),
      'utf8'
    );
    expect(tgShellText).not.toContain('tgRejectionReason');
  });
});

describe('6. Student & TG View Vault Helpers ("Pending" Fallback & Batch Merging)', () => {
  it('builds Student and TG Vault records with explicit Pending values for uncompleted onboarding', async () => {
    const { buildStudentVaultRecords, buildTGVaultRecords } = await import('./src/utils/vaultHelpers');
    const batches = [
      {
        id: 'batch_2025_29',
        name: '2025-29',
        academicYear: '2025-2029',
        departmentId: 'First Year Engineering',
        status: 'ACTIVE' as const,
        createdAt: 1000,
        updatedAt: 1000,
        createdBy: 'hod_1',
      },
    ];
    const studentUser = {
      uid: 'stu_1',
      loginId: 'rahul527@sistec.com',
      role: 'STUDENT' as const,
      displayName: 'Rahul Sharma',
      accountStatus: 'ACTIVE' as const,
      profileCompleted: false,
      mustChangePassword: true,
      createdAt: 1000,
      updatedAt: 1000,
    };
    const tgUser = {
      uid: 'tg_1',
      loginId: 'amit184@tg.com',
      role: 'TG' as const,
      displayName: 'Prof. Amit',
      accountStatus: 'ACTIVE' as const,
      profileCompleted: false,
      mustChangePassword: true,
      createdAt: 1000,
      updatedAt: 1000,
    };
    const invites = [
      {
        id: 'inv_1',
        loginId: 'rahul527@sistec.com',
        displayName: 'Rahul Sharma',
        role: 'STUDENT' as const,
        branch: 'CSE',
        batchId: 'batch_2025_29',
        batchName: '2025-29',
        status: 'CLAIMED' as const,
        claimedByUid: 'stu_1',
        createdBy: 'hod_1',
        createdAt: 1000,
        updatedAt: 1000,
      },
    ];

    const stuVault = buildStudentVaultRecords([studentUser], invites, [], batches);
    expect(stuVault).toHaveLength(1);
    expect(stuVault[0].branch).toBe('CSE');
    expect(stuVault[0].batchName).toBe('2025-29');
    expect(stuVault[0].assignedTgName).toBe('Pending');
    expect(stuVault[0].parentContact).toBe('Pending');
    expect(stuVault[0].contactNumber).toBe('Pending');
    expect(stuVault[0].profileStatusLabel).toBe('Pending');
    expect(stuVault[0].recoveryEmailVerified).toBe(false);

    const tgVault = buildTGVaultRecords([tgUser], [], [], batches);
    expect(tgVault).toHaveLength(1);
    expect(tgVault[0].contactNumber).toBe('Pending');
    expect(tgVault[0].profileStatusLabel).toBe('Pending');
    expect(tgVault[0].recoveryEmailVerified).toBe(false);
  });
});

describe('7. Permanent Student/TG Purge Architecture (Firestore + Server + Cloud Functions)', () => {
  it('enforces fixed HOD email check and permanent Student/TG purge in functions/src/index.ts, server, and views', () => {
    const fnText = fs.readFileSync(path.join(rootDir, 'functions/src/index.ts'), 'utf8');
    expect(fnText).toContain("FIXED_HOD_EMAIL = 'praneetsoni20480@gmail.com'");
    expect(fnText).toContain('hodPurgeUserAccount');
    expect(fnText).toContain('hodDeleteTgAccount');
    expect(fnText).not.toContain('hodResetUserPassword');
    expect(fnText).toContain('deleteUser(targetUid)');
    expect(fnText).toContain('Cannot delete the HOD administrator account.');

    const studentsViewText = fs.readFileSync(
      path.join(rootDir, 'src/components/hod/StudentsManagementView.tsx'),
      'utf8'
    );
    const tgsViewText = fs.readFileSync(
      path.join(rootDir, 'src/components/hod/TGsManagementView.tsx'),
      'utf8'
    );
    expect(studentsViewText).not.toContain('Change Student Password');
    expect(studentsViewText).not.toContain('resetUserPasswordByHOD');
    expect(studentsViewText).toContain('purgeStudentAccountByHOD');
    expect(studentsViewText).toContain('Confirm Permanent Purge');

    expect(tgsViewText).not.toContain('Change TG Password');
    expect(tgsViewText).not.toContain('resetUserPasswordByHOD');
    expect(tgsViewText).toContain('purgeTGAccountByHOD');
    expect(tgsViewText).toContain('Confirm Permanent Purge');
  });
});

describe('8. Firebase Email Link Verification, Immutable Profiles & Institutional Reset Architecture', () => {
  it('enforces one-time verified creation, HOD-only TG reassignment, and permanent purge rules in firestore.rules', () => {
    expect(rulesText).toMatch(
      /match \/studentProfiles\/\{uid\}[\s\S]*incoming\(\)\.recoveryEmailVerified == true[\s\S]*allow update: if isHOD\(\)[\s\S]*affectedKeys\(\)\.hasOnly\(\[\s*'assignedTgUid', 'assignedTgName', 'updatedAt'\s*\]\)[\s\S]*allow delete: if isHOD\(\) && isValidId\(uid\);/
    );
    expect(rulesText).toMatch(
      /match \/tgProfiles\/\{uid\}[\s\S]*!\('profileCompletedAt' in existing\(\)\)[\s\S]*allow delete: if isHOD\(\) && isValidId\(uid\);/
    );
    expect(rulesText).toMatch(
      /match \/users\/\{uid\}[\s\S]*allow delete: if isHOD\(\)[\s\S]*uid != request\.auth\.uid[\s\S]*existing\(\)\.role in \['TG', 'STUDENT'\]/
    );
    expect(rulesText).toMatch(
      /match \/gatePassRequests\/\{requestId\}[\s\S]*allow delete: if isValidId\(requestId\) && \([\s\S]*isHOD\(\) \|\|/
    );
    expect(rulesText).toMatch(
      /match \/recoveryRateLimits\/\{limitId\}[\s\S]*allow read, write: if false;/
    );
    expect(rulesText).toMatch(
      /match \/recoveryChallenges\/\{challengeId\}[\s\S]*allow read, write: if false;/
    );
    expect(rulesText).toContain("affectedKeys().hasOnly([\n              'mustChangePassword', 'updatedAt'");
    expect(rulesText).toContain(
      "affectedKeys().hasOnly([\n              'displayName', 'profileCompleted', 'recoveryEmail', 'recoveryEmailVerified', 'updatedAt'\n            ])"
    );
    expect(rulesText).toContain("affectedKeys().hasOnly(['accountStatus', 'updatedAt'])");
  });

  it('wires Firebase Email Link verification in Onboarding Modals & Password Recovery, removes Edit affordance, and wires ResetPasswordScreen', () => {
    const appText = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');
    const loginText = fs.readFileSync(path.join(rootDir, 'src/pages/LoginPage.tsx'), 'utf8');
    const studentModalText = fs.readFileSync(
      path.join(rootDir, 'src/components/auth/ProfileSetupModal.tsx'),
      'utf8'
    );
    const tgModalText = fs.readFileSync(
      path.join(rootDir, 'src/components/auth/TGOnboardingModal.tsx'),
      'utf8'
    );
    const serverText = fs.readFileSync(
      path.join(rootDir, 'server/recoveryService.ts'),
      'utf8'
    );

    const tgShellText = fs.readFileSync(
      path.join(rootDir, 'src/components/tg/TgDashboardShell.tsx'),
      'utf8'
    );
    const studentShellText = fs.readFileSync(
      path.join(rootDir, 'src/components/student/StudentDashboardShell.tsx'),
      'utf8'
    );

    expect(tgShellText).toContain('Profile Locked');
    expect(studentShellText).toContain('Profile Locked');
    expect(appText).toContain('TgDashboardShell');
    expect(appText).toContain('ResetPasswordScreen');
    expect(appText).toContain('isFirebaseEmailVerificationLink');
    expect(appText).toContain('passwordRecoveryVerify');
    expect(appText).toContain('isProfileModalOpen && !currentUser.profileCompleted');
    expect(appText).not.toContain("{studentProfile ? 'Edit' : 'Complete Setup'}");
    expect(studentModalText).toContain('Send Verification Link');
    expect(studentModalText).toContain('completeRecoveryEmailLinkVerification');
    expect(tgModalText).toContain('Send Verification Link');
    expect(tgModalText).toContain('completeRecoveryEmailLinkVerification');
    expect(loginText).toContain('Forgot Password?');
    expect(loginText).not.toContain('HOD Forgot Password?');
    expect(loginText).toContain('requestForgotPasswordRecovery');
    expect(loginText).toContain('completePasswordResetWithEmailLink');
    expect(serverText).toContain('/confirm-link-reset');
    expect(serverText).toContain('/purge-auth-user');
  });

  it('validates recovery email exclusions, oobCode extraction, and sliding-window rate limits', async () => {
    const {
      validatePersonalRecoveryEmail,
      extractOobCodeFromResetLink,
      checkSlidingWindowMemoryLimit,
    } = await import('./server/recoveryService');
    const { recoveryEmailSchema } = await import('./src/types');

    // Reject institutional domains & HOD email in both frontend Zod and backend validator
    expect(validatePersonalRecoveryEmail('rahul1234@sistec.com').valid).toBe(false);
    expect(validatePersonalRecoveryEmail('prof9876@tg.com').valid).toBe(false);
    expect(validatePersonalRecoveryEmail('praneetsoni20480@gmail.com').valid).toBe(false);
    expect(validatePersonalRecoveryEmail('student.personal@gmail.com').valid).toBe(true);

    expect(recoveryEmailSchema.safeParse('rahul1234@sistec.com').success).toBe(false);
    expect(recoveryEmailSchema.safeParse('prof9876@tg.com').success).toBe(false);
    expect(recoveryEmailSchema.safeParse('praneetsoni20480@gmail.com').success).toBe(false);
    expect(recoveryEmailSchema.safeParse('student.personal@gmail.com').success).toBe(true);

    const sampleLink =
      'https://ai-studio-project-gatepass.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=ABC_XYZ_999&apiKey=AIzaTest';
    expect(extractOobCodeFromResetLink(sampleLink)).toBe('ABC_XYZ_999');
    expect(extractOobCodeFromResetLink('not-a-url')).toBeNull();

    const key = `unit_test_rl_${Date.now()}`;
    expect(checkSlidingWindowMemoryLimit(key, 2, 60_000, 1000)).toBe(true);
    expect(checkSlidingWindowMemoryLimit(key, 2, 60_000, 2000)).toBe(true);
    expect(checkSlidingWindowMemoryLimit(key, 2, 60_000, 3000)).toBe(false);
    expect(checkSlidingWindowMemoryLimit(key, 2, 60_000, 65_000)).toBe(true);

    const authServiceText = fs.readFileSync(
      path.join(rootDir, 'src/services/authService.ts'),
      'utf8'
    );
    expect(authServiceText).toContain('normalizeFirebaseVerificationUrl');
  });
});

describe('9. Role-Based FCM Web Push Notifications, Routing & Service Worker Contracts', () => {
  it('enforces server-only creation on notifications, notificationDevices, and notificationEventLocks in firestore.rules', () => {
    expect(rulesText).toMatch(
      /match \/notifications\/\{notificationId\}[\s\S]*allow create: if false;/
    );
    expect(rulesText).toMatch(
      /match \/notifications\/\{notificationId\}[\s\S]*existing\(\)\.recipientUserId == request\.auth\.uid/
    );
    expect(rulesText).toMatch(
      /match \/notifications\/\{notificationId\}[\s\S]*affectedKeys\(\)\.hasOnly\(\['read', 'readAt', 'updatedAt'\]\)/
    );
    expect(rulesText).toMatch(
      /match \/notificationDevices\/\{deviceDocId\}[\s\S]*allow create, update, delete: if false;/
    );
    expect(rulesText).toMatch(
      /match \/notificationEventLocks\/\{lockId\}[\s\S]*allow read, write: if false;/
    );
  });

  it('ships a root firebase-messaging-sw.js without private keys and without localStorage in src/', () => {
    const swPath = path.join(rootDir, 'public/firebase-messaging-sw.js');
    expect(fs.existsSync(swPath)).toBe(true);
    const swText = fs.readFileSync(swPath, 'utf8');
    expect(swText).toContain('onBackgroundMessage');
    expect(swText).toContain('notificationclick');
    expect(swText).toContain('showNotification');
    expect(swText).not.toContain('PRIVATE KEY');
    expect(swText).not.toContain('FIREBASE_SERVICE_ACCOUNT_JSON');

    const vercelConfig = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
    const hasSwHeader = Array.isArray(vercelConfig.headers) &&
      vercelConfig.headers.some((h: { source?: string }) => h.source === '/firebase-messaging-sw.js');
    expect(hasSwHeader).toBe(true);
  });

  it('enforces strict role-based notification routing (Student->TG, TG->HOD, HOD->Student) and rejects unauthorized callers', async () => {
    const {
      validateDispatchRequestEligibility,
      buildGatePassNotificationCopy,
      isValidSafeInternalUrl,
      isPermanentInvalidTokenError,
      chunkArray,
    } = await import('./server/pushService');

    const baseReq = {
      id: 'GP2026-12345',
      gatePassNo: 'GP2026-12345',
      studentUid: 'stu_1',
      studentName: 'Aarav Patel',
      branch: 'CSE',
      academicBatch: '2025-29',
      reason: 'Medical checkup with family',
      status: 'PENDING_TG',
      tgUid: 'tg_assigned',
      tgName: 'Prof. Sharma',
    };

    // Event 1: GATE_PASS_CREATED -> ONLY assigned TG
    expect(
      validateDispatchRequestEligibility({
        eventType: 'GATE_PASS_CREATED',
        callerUid: 'stu_1',
        callerRole: 'STUDENT',
        callerStatus: 'ACTIVE',
        isAuthoritativeHod: false,
        reqData: baseReq,
      }).allowed
    ).toBe(true);

    expect(
      validateDispatchRequestEligibility({
        eventType: 'GATE_PASS_CREATED',
        callerUid: 'stu_other',
        callerRole: 'STUDENT',
        callerStatus: 'ACTIVE',
        isAuthoritativeHod: false,
        reqData: baseReq,
      }).allowed
    ).toBe(false);

    const copy1 = buildGatePassNotificationCopy('GATE_PASS_CREATED', baseReq);
    expect(copy1.recipientRole).toBe('TG');
    expect(copy1.safeInternalUrl).toBe('/?section=PENDING&requestId=GP2026-12345');
    expect(copy1.dedupeKey).toBe('GATE_PASS_CREATED_GP2026-12345');

    // Event 2: TG_APPROVED -> ONLY HOD (never non-assigned TG or student)
    const pendingHodReq = {
      ...baseReq,
      status: 'PENDING_HOD',
      tgDecision: 'APPROVED',
    };

    expect(
      validateDispatchRequestEligibility({
        eventType: 'TG_APPROVED',
        callerUid: 'tg_assigned',
        callerRole: 'TG',
        callerStatus: 'ACTIVE',
        isAuthoritativeHod: false,
        reqData: pendingHodReq,
      }).allowed
    ).toBe(true);

    expect(
      validateDispatchRequestEligibility({
        eventType: 'TG_APPROVED',
        callerUid: 'tg_unrelated',
        callerRole: 'TG',
        callerStatus: 'ACTIVE',
        isAuthoritativeHod: false,
        reqData: pendingHodReq,
      }).allowed
    ).toBe(false);

    const copy2 = buildGatePassNotificationCopy('TG_APPROVED', pendingHodReq);
    expect(copy2.recipientRole).toBe('HOD');
    expect(copy2.safeInternalUrl).toBe('/?section=HOME&tab=PENDING_APPROVAL&requestId=GP2026-12345');
    expect(copy2.dedupeKey).toBe('TG_APPROVED_GP2026-12345');

    // Event 3: HOD_APPROVED -> ONLY concerned Student (and only by authoritative HOD)
    const activePassReq = {
      ...pendingHodReq,
      status: 'APPROVED_ACTIVE',
      hodUid: 'hod_1',
      hodName: 'Dr. Vivek Sharma (HOD)',
      hodDecision: 'APPROVED',
    };

    expect(
      validateDispatchRequestEligibility({
        eventType: 'HOD_APPROVED',
        callerUid: 'hod_1',
        callerRole: 'HOD',
        callerStatus: 'ACTIVE',
        isAuthoritativeHod: true,
        reqData: activePassReq,
      }).allowed
    ).toBe(true);

    expect(
      validateDispatchRequestEligibility({
        eventType: 'HOD_APPROVED',
        callerUid: 'tg_assigned',
        callerRole: 'TG',
        callerStatus: 'ACTIVE',
        isAuthoritativeHod: false,
        reqData: activePassReq,
      }).allowed
    ).toBe(false);

    const copy3 = buildGatePassNotificationCopy('HOD_APPROVED', activePassReq);
    expect(copy3.recipientRole).toBe('STUDENT');
    expect(copy3.safeInternalUrl).toBe('/?tab=ACTIVE_PASS&requestId=GP2026-12345');
    expect(copy3.dedupeKey).toBe('HOD_APPROVED_GP2026-12345');

    // Safe internal URL & token cleanup helpers
    expect(isValidSafeInternalUrl('/?tab=ACTIVE_PASS&requestId=GP2026-12345')).toBe(true);
    expect(isValidSafeInternalUrl('https://evil.example.com/phish')).toBe(false);
    expect(isValidSafeInternalUrl('//evil.example.com')).toBe(false);
    expect(isValidSafeInternalUrl('javascript:alert(1)')).toBe(false);

    expect(isPermanentInvalidTokenError('messaging/registration-token-not-registered')).toBe(true);
    expect(isPermanentInvalidTokenError('messaging/invalid-registration-token')).toBe(true);
    expect(isPermanentInvalidTokenError('messaging/internal-error')).toBe(false);

    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('10. Onboarding Draft Persistence, Privacy Cleanups, HOD/TG History & TG Sidebar Isolation', () => {
  it('removes Archive Batch controls and copy-paste verification UI while exposing IndexedDB onboarding draft storage', async () => {
    const batchServiceText = fs.readFileSync(path.join(rootDir, 'src/services/batchService.ts'), 'utf8');
    const batchModalText = fs.readFileSync(
      path.join(rootDir, 'src/components/hod/BatchManagementModal.tsx'),
      'utf8'
    );
    const createBatchModalText = fs.readFileSync(
      path.join(rootDir, 'src/components/hod/CreateBatchModal.tsx'),
      'utf8'
    );
    const studentModalText = fs.readFileSync(
      path.join(rootDir, 'src/components/auth/ProfileSetupModal.tsx'),
      'utf8'
    );
    const tgModalText = fs.readFileSync(
      path.join(rootDir, 'src/components/auth/TGOnboardingModal.tsx'),
      'utf8'
    );
    const loginText = fs.readFileSync(path.join(rootDir, 'src/pages/LoginPage.tsx'), 'utf8');

    expect(batchServiceText).not.toContain('archiveBatch');
    expect(batchModalText).not.toContain('Archive Batch');
    expect(batchModalText).not.toContain('archiveBatch');
    expect(createBatchModalText).not.toContain('Archive Batch');
    expect(createBatchModalText).not.toContain('archiveBatch');

    for (const content of [studentModalText, tgModalText, loginText]) {
      expect(content).not.toContain('Copy-Paste');
      expect(content).not.toContain('Authorized Domains');
    }

    const draftStorage = await import('./src/utils/onboardingDraftStorage');
    expect(typeof draftStorage.saveStudentDraft).toBe('function');
    expect(typeof draftStorage.loadStudentDraft).toBe('function');
    expect(typeof draftStorage.clearStudentDraft).toBe('function');
    expect(typeof draftStorage.saveTgDraft).toBe('function');
    expect(typeof draftStorage.loadTgDraft).toBe('function');
    expect(typeof draftStorage.clearTgDraft).toBe('function');
  });

  it('keeps user-facing UI views free of internal technical identifiers and enforces read-only TG Student Vault', async () => {
    const uiFiles = [
      ...walkFiles(path.join(rootDir, 'src/components'), /\.(ts|tsx)$/),
      ...walkFiles(path.join(rootDir, 'src/pages'), /\.(ts|tsx)$/),
    ];
    for (const file of uiFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/\bFirestore\b/);
      expect(content).not.toContain('Admin SDK');
      expect(content).not.toContain('Legacy Record');
      expect(content).not.toContain('VAPID');
      expect(content).not.toContain('Brevo');
    }

    const tgShellText = fs.readFileSync(
      path.join(rootDir, 'src/components/tg/TgDashboardShell.tsx'),
      'utf8'
    );
    expect(tgShellText).toContain('Pending Requests');
    expect(tgShellText).toContain('View Students');
    expect(tgShellText).toContain('Gate Pass History');
    expect(tgShellText).toContain('Student Information Vault');
    expect(tgShellText).not.toContain('Purge');

    const { buildStudentVaultRecordForTG } = await import('./src/utils/vaultHelpers');
    const vault = buildStudentVaultRecordForTG({
      uid: 'stu_tg_1',
      loginId: 'meera1234@sistec.com',
      fullName: 'Meera Nair',
      contactNumber: '9876543210',
      branch: 'CSE',
      batchId: 'b1',
      batchName: '2025-29',
      assignedTgUid: 'tg_1',
      assignedTgName: 'Prof. Sharma',
      parentContact: '9876543211',
      photoUrl: 'data:image/jpeg;base64,abc',
      recoveryEmail: 'meera.personal@gmail.com',
      recoveryEmailVerified: true,
      profileCompletedAt: 1700000000000,
      createdAt: 1700000000000,
      updatedAt: 1700000000000,
    });
    expect(vault.recoveryEmailVerified).toBe(true);
    expect(vault.recoveryEmailMasked).not.toBe('meera.personal@gmail.com');
    expect(vault.recoveryEmailMasked).toContain('@gmail.com');
  });

  it('filters HOD pending table, inclusive IST dates, HOD history statuses, and TG history statuses accurately', async () => {
    const {
      getISTDateKey,
      matchesISTDateRange,
      filterPendingHodRequests,
      filterHodHistoryRequests,
      filterTgHistoryRequests,
    } = await import('./src/utils/historyFilters');

    // 2026-03-15T18:20:00Z is 2026-03-15 23:50:00 IST
    const lateNightIst = Date.parse('2026-03-15T18:20:00.000Z');
    // 2026-03-15T18:40:00Z is 2026-03-16 00:10:00 IST
    const earlyMorningNextDayIst = Date.parse('2026-03-15T18:40:00.000Z');

    expect(getISTDateKey(lateNightIst)).toBe('2026-03-15');
    expect(getISTDateKey(earlyMorningNextDayIst)).toBe('2026-03-16');
    expect(matchesISTDateRange(lateNightIst, '2026-03-15', '2026-03-15')).toBe(true);
    expect(matchesISTDateRange(earlyMorningNextDayIst, '2026-03-15', '2026-03-15')).toBe(false);
    expect(matchesISTDateRange(earlyMorningNextDayIst, '2026-03-15', '2026-03-16')).toBe(true);

    const makeReq = (overrides: Record<string, unknown>) =>
      ({
        id: 'GP-1',
        gatePassNo: 'GP-1',
        studentUid: 's1',
        studentLoginId: 's1@sistec.com',
        studentName: 'Aarav Patel',
        branch: 'CSE',
        academicBatch: '2025-29',
        parentContact: '9876543210',
        photoUrl: '',
        reason: 'Hospital appointment',
        status: 'PENDING_TG',
        tgUid: 'tg_1',
        tgName: 'Prof. Sharma',
        createdAt: lateNightIst,
        updatedAt: lateNightIst,
        ...overrides,
      }) as import('./src/types').GatePassRequest;

    const rPendingTg = makeReq({ id: 'GP-1', gatePassNo: 'GP-1', status: 'PENDING_TG' });
    const rPendingHod = makeReq({
      id: 'GP-2',
      gatePassNo: 'GP-2',
      studentName: 'Diya Singh',
      branch: 'ECE',
      tgUid: 'tg_2',
      tgName: 'Prof. Verma',
      status: 'PENDING_HOD',
      tgDecision: 'APPROVED',
      createdAt: earlyMorningNextDayIst,
    });
    const rActive = makeReq({
      id: 'GP-3',
      gatePassNo: 'GP-3',
      studentName: 'Kabir Mehta',
      status: 'APPROVED_ACTIVE',
      tgDecision: 'APPROVED',
      hodDecision: 'APPROVED',
    });
    const rExpired = makeReq({
      id: 'GP-4',
      gatePassNo: 'GP-4',
      studentName: 'Neha Joshi',
      status: 'EXPIRED',
      tgDecision: 'APPROVED',
      hodDecision: 'APPROVED',
    });

    const all = [rPendingTg, rPendingHod, rActive, rExpired];

    expect(filterPendingHodRequests([rPendingHod], 'diya')).toHaveLength(1);
    expect(filterPendingHodRequests([rPendingHod], 'ece')).toHaveLength(1);
    expect(filterPendingHodRequests([rPendingHod], 'unrelated')).toHaveLength(0);

    // HOD combined AND filtering
    expect(
      filterHodHistoryRequests(all, {
        studentName: '',
        branch: 'ALL',
        tgUid: 'ALL',
        dateFrom: '',
        dateTo: '',
        status: 'PENDING',
      }).map((r) => r.id)
    ).toEqual(['GP-1', 'GP-2']);

    expect(
      filterHodHistoryRequests(all, {
        studentName: '',
        branch: 'ALL',
        tgUid: 'ALL',
        dateFrom: '',
        dateTo: '',
        status: 'TG_APPROVED',
      }).map((r) => r.id)
    ).toEqual(['GP-2']);

    expect(
      filterHodHistoryRequests(all, {
        studentName: '',
        branch: 'ALL',
        tgUid: 'ALL',
        dateFrom: '',
        dateTo: '',
        status: 'HOD_APPROVED',
      }).map((r) => r.id)
    ).toEqual(['GP-3', 'GP-4']);

    expect(
      filterHodHistoryRequests(all, {
        studentName: 'diya',
        branch: 'ECE',
        tgUid: 'tg_2',
        dateFrom: '2026-03-16',
        dateTo: '2026-03-16',
        status: 'TG_APPROVED',
      }).map((r) => r.id)
    ).toEqual(['GP-2']);

    // TG combined AND filtering (scoped requests)
    const tg1Requests = [rPendingTg, rActive, rExpired];
    expect(
      filterTgHistoryRequests(tg1Requests, {
        branch: 'ALL',
        dateFrom: '',
        dateTo: '',
        status: 'PENDING',
      }).map((r) => r.id)
    ).toEqual(['GP-1']);

    expect(
      filterTgHistoryRequests(all, {
        branch: 'ECE',
        dateFrom: '2026-03-16',
        dateTo: '2026-03-16',
        status: 'APPROVED',
      }).map((r) => r.id)
    ).toEqual(['GP-2']);

    expect(
      filterTgHistoryRequests(tg1Requests, {
        branch: 'CSE',
        dateFrom: '2026-03-15',
        dateTo: '2026-03-15',
        status: 'HOD_APPROVED',
      }).map((r) => r.id)
    ).toEqual(['GP-3', 'GP-4']);
  });
});

describe('11. Hardened Authorization Contracts, Storage Privacy & Atomic Transition Invariants', () => {
  it('enforces active-account checks and student identity binding in firestore.rules without audit helpers', () => {
    expect(rulesText).toContain('function isActiveUser()');
    expect(rulesText).toContain('(!hasUserDoc() || getUserData().accountStatus == \'ACTIVE\')');
    expect(rulesText).toContain('function requestMatchesStudentProfile(reqData, stuProfile, tgDir)');
    expect(rulesText).toContain('incoming().loginId == getUserData().loginId');
    expect(rulesText).toContain("getBatchData(incoming().batchId).status == 'ACTIVE'");
    expect(rulesText).toContain('incoming().batchName == getBatchData(incoming().batchId).name');
    expect(rulesText).toContain('incoming().assignedTgName == getTgDirectory(incoming().assignedTgUid).fullName');
    expect(rulesText).toContain('^GP[0-9]{4}-([0-9]{5}|[A-Z0-9]{8,12})$');
    expect(rulesText).not.toContain('isValidAuditActionForRole');
  });

  it('locks down Storage profile photographs to owner/HOD with strict MIME type, size, and delete denial', () => {
    const storageRulesText = fs.readFileSync(path.join(rootDir, 'storage.rules'), 'utf8');
    expect(storageRulesText).toContain('allow read: if isValidProfilePhotoName(fileName) && (isOwner(uid) || isHodUser());');
    expect(storageRulesText).not.toContain('allow read: if isAuthenticated()');
    expect(storageRulesText).toContain("contentType.matches('image/(jpeg|jpg|png|webp)')");
    expect(storageRulesText).toContain('request.resource.size < 1 * 1024 * 1024');
    expect(storageRulesText).toContain('allow delete: if false;');
  });

  it('ships HTTP security headers and camera-preserving Permissions-Policy in vercel.json without dangerous client sinks', () => {
    const vercelConfig = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
    const globalHeadersRule = (vercelConfig.headers as Array<{ source: string; headers: Array<{ key: string; value: string }> }>).find(
      (h) => h.source === '/(.*)'
    );
    expect(globalHeadersRule).toBeDefined();
    const headerMap = new Map(globalHeadersRule!.headers.map((h) => [h.key, h.value]));
    expect(headerMap.get('X-Frame-Options')).toBe('DENY');
    expect(headerMap.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headerMap.get('Permissions-Policy')).toContain('camera=(self)');
    expect(headerMap.get('Strict-Transport-Security')).toContain('max-age=31536000');

    const srcFiles = walkFiles(path.join(rootDir, 'src'), /\.(ts|tsx)$/);
    for (const file of srcFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('dangerouslySetInnerHTML');
      expect(content).not.toMatch(/\beval\s*\(/);
      expect(content).not.toMatch(/\.innerHTML\s*=/);
    }
  });
});

describe('12. HOD One-Go Academic Batch + All Students Permanent Purge Contract', () => {
  it('permits HOD-only batch deletion and BATCH_PURGE rate-limit scope across rules & blueprint without audit entity', () => {
    expect(rulesText).toMatch(
      /match \/batches\/\{batchId\}[\s\S]*allow delete: if isHOD\(\) && isValidId\(batchId\);/
    );
    expect(blueprint.entities.AuditEvent).toBeUndefined();
    expect(blueprint.entities.RecoveryRateLimit.properties.scope.enum).toContain('BATCH_PURGE');
  });

  it('wires purgeBatchAndAllStudentsByHOD and bulk server endpoint across service, server, and HOD UI', () => {
    const authServiceText = fs.readFileSync(
      path.join(rootDir, 'src/services/authService.ts'),
      'utf8'
    );
    const serverRecoveryText = fs.readFileSync(
      path.join(rootDir, 'server/recoveryService.ts'),
      'utf8'
    );
    const batchModalText = fs.readFileSync(
      path.join(rootDir, 'src/components/hod/BatchManagementModal.tsx'),
      'utf8'
    );
    const studentsViewText = fs.readFileSync(
      path.join(rootDir, 'src/components/hod/StudentsManagementView.tsx'),
      'utf8'
    );

    expect(authServiceText).toContain('purgeBatchAndAllStudentsByHOD');
    expect(authServiceText).toContain('/api/recovery/purge-batch-auth-users');
    expect(serverRecoveryText).toContain("router.post('/purge-batch-auth-users'");
    expect(serverRecoveryText).toContain('adminRes.adminAuth.deleteUsers');
    expect(batchModalText).toContain('purgeBatchAndAllStudentsByHOD');
    expect(batchModalText).toContain('Purge Batch');
    expect(batchModalText).toContain('Confirm Permanent Batch Purge');
    expect(studentsViewText).toContain('purgeBatchAndAllStudentsByHOD');
    expect(studentsViewText).toContain('Purge Batch');
    expect(studentsViewText).toContain('Confirm Permanent Batch Purge');
  });

  it('excludes deleted batches from TG vault records when building TG views', async () => {
    const { buildTGVaultRecords } = await import('./src/utils/vaultHelpers');
    const tgUser = {
      uid: 'tg_1',
      loginId: 'sharma1234@tg.com',
      role: 'TG' as const,
      displayName: 'Prof. Sharma',
      accountStatus: 'ACTIVE' as const,
      profileCompleted: true,
      mustChangePassword: false,
      createdAt: 1000,
      updatedAt: 1000,
    };
    const tgProfiles = [
      {
        uid: 'tg_1',
        loginId: 'sharma1234@tg.com',
        fullName: 'Prof. Sharma',
        contactNumber: '9876543210',
        assignedBatchIds: ['batch_deleted', 'batch_active'],
        createdAt: 1000,
      },
    ];
    const tgDir = [
      {
        uid: 'tg_1',
        loginId: 'sharma1234@tg.com',
        fullName: 'Prof. Sharma',
        contactNumber: '9876543210',
        assignedBatchIds: ['batch_active'],
        createdAt: 1000,
      },
    ];
    const batches = [
      {
        id: 'batch_active',
        name: '2025-29',
        academicYear: '2025-2029',
        departmentId: 'CSE',
        status: 'ACTIVE' as const,
        createdAt: 1000,
        updatedAt: 1000,
        createdBy: 'hod_1',
      },
    ];

    const records = buildTGVaultRecords([tgUser], tgProfiles, tgDir, batches);
    expect(records).toHaveLength(1);
    expect(records[0].assignedBatchNames).toEqual(['2025-29']);
  });
});

describe('13. Null-Resource Get Guards & Sanitized User Error Formatting', () => {
  it('guards resource == null on all allow get rules that inspect existing()', () => {
    const guardedMatches = [
      /match \/invites\/\{inviteId\}[\s\S]*allow get:[\s\S]*\(resource == null \|\| existing\(\)\.loginId == request\.auth\.token\.email\)/,
      /match \/studentProfiles\/\{uid\}[\s\S]*allow get:[\s\S]*\(resource == null \|\| existing\(\)\.assignedTgUid == request\.auth\.uid\)/,
      /match \/studentRequestLocks\/\{uid\}[\s\S]*allow get:[\s\S]*isHOD\(\)[\s\S]*\(resource == null \|\| existing\(\)\.tgUid == request\.auth\.uid\)/,
      /match \/gatePassRequests\/\{requestId\}[\s\S]*allow get:[\s\S]*\(resource == null \|\| existing\(\)\.studentUid == request\.auth\.uid\)[\s\S]*\(resource == null \|\| existing\(\)\.tgUid == request\.auth\.uid\)/,
      /match \/notificationDevices\/\{deviceDocId\}[\s\S]*allow get:[\s\S]*\(resource == null \|\| existing\(\)\.userId == request\.auth\.uid\)/,
      /match \/notifications\/\{notificationId\}[\s\S]*allow get:[\s\S]*\(resource == null \|\| existing\(\)\.recipientUserId == request\.auth\.uid\)/,
    ];
    for (const pattern of guardedMatches) {
      expect(rulesText).toMatch(pattern);
    }
  });

  it('sanitizes raw JSON diagnostic errors and Auth codes into clean user messages without banned technical terms', async () => {
    const { formatUserErrorMessage } = await import('./src/utils/errorMessage');

    const rawGatePassJson = JSON.stringify({
      error: 'Missing or insufficient permissions.',
      operationType: 'create',
      path: 'gatePassRequests/new',
    });
    const gatePassMsg = formatUserErrorMessage(new Error(rawGatePassJson));
    expect(gatePassMsg).not.toContain('{');
    expect(gatePassMsg).not.toContain('operationType');
    expect(gatePassMsg).toContain('gate pass request');

    const rawAuthErr = Object.assign(new Error('Firebase: Error (auth/wrong-password).'), {
      code: 'auth/wrong-password',
    });
    const authMsg = formatUserErrorMessage(rawAuthErr);
    expect(authMsg).not.toContain('Firebase:');
    expect(authMsg).not.toContain('auth/wrong-password');

    expect(formatUserErrorMessage(new Error('REAUTH_REQUIRED'))).toBe('REAUTH_REQUIRED');
    expect(formatUserErrorMessage(new Error('The client is offline.'))).toContain('internet connection');
    expect(
      formatUserErrorMessage('[code=unavailable]: Failed to get document because the client is offline.')
    ).toContain('internet connection');
    expect(
      formatUserErrorMessage(new Error('Could not reach Cloud Firestore backend.'))
    ).toContain('internet connection');
    expect(
      formatUserErrorMessage('Your assigned Teacher Guardian is currently unavailable. Contact HOD.')
    ).toBe('Your assigned Teacher Guardian is currently unavailable. Contact HOD.');
    expect(
      formatUserErrorMessage(
        'Institutional sign-in is temporarily unavailable. Please contact your department administrator.'
      )
    ).toBe(
      'Institutional sign-in is temporarily unavailable. Please contact your department administrator.'
    );
    expect(formatUserErrorMessage({ code: 'resource-exhausted' }, 'Safe fallback')).toBe(
      'Service is busy, try again later.'
    );
    expect(formatUserErrorMessage(new Error('{"unexpected":"json"}'), 'Safe fallback')).toBe('Safe fallback');

    const { isResourceExhaustedError } = await import('./src/firebase');
    expect(isResourceExhaustedError({ code: 'resource-exhausted' })).toBe(true);
    expect(isResourceExhaustedError(new Error('Quota exceeded on Firestore'))).toBe(true);
    expect(isResourceExhaustedError(new Error('Permission denied'))).toBe(false);

    const errorUtilText = fs.readFileSync(
      path.join(rootDir, 'src/utils/errorMessage.ts'),
      'utf8'
    );
    expect(errorUtilText).not.toMatch(/\bFirestore\b/);
    expect(errorUtilText).not.toContain('Admin SDK');
    expect(errorUtilText).not.toContain('Legacy Record');
    expect(errorUtilText).not.toContain('VAPID');
    expect(errorUtilText).not.toContain('Brevo');
  });
});

describe('14. HOD One-Go Delete All Teacher Guardians (TGs) Permanent Purge Contract', () => {
  it('syncs TG_BULK_PURGE scope across blueprint and server with audit types removed', () => {
    const typesText = fs.readFileSync(path.join(rootDir, 'src/types/index.ts'), 'utf8');
    const adminFirebaseText = fs.readFileSync(
      path.join(rootDir, 'server/adminFirebase.ts'),
      'utf8'
    );

    expect(typesText).not.toContain('AuditAction');
    expect(typesText).not.toContain("'ALL_TGS_PURGED'");
    expect(blueprint.entities.AuditEvent).toBeUndefined();
    expect(blueprint.entities.RecoveryRateLimit.properties.scope.enum).toContain('TG_BULK_PURGE');
    expect(adminFirebaseText).toContain("'TG_BULK_PURGE'");
  });

  it('wires purgeAllTGsByHOD, backend bulk TG purge endpoint, and Delete All TGs confirmation modal without audit writes', () => {
    const authServiceText = fs.readFileSync(
      path.join(rootDir, 'src/services/authService.ts'),
      'utf8'
    );
    const serverRecoveryText = fs.readFileSync(
      path.join(rootDir, 'server/recoveryService.ts'),
      'utf8'
    );
    const tgsViewText = fs.readFileSync(
      path.join(rootDir, 'src/components/hod/TGsManagementView.tsx'),
      'utf8'
    );
    const hodShellText = fs.readFileSync(
      path.join(rootDir, 'src/components/hod/HodDashboardShell.tsx'),
      'utf8'
    );

    expect(authServiceText).toContain('async purgeAllTGsByHOD(');
    expect(authServiceText).toContain('/api/recovery/purge-all-tgs-auth-users');
    expect(authServiceText).not.toContain('gatePassAuditEvents');

    expect(serverRecoveryText).toContain("router.post('/purge-all-tgs-auth-users'");
    expect(serverRecoveryText).toContain("role === 'TG'");
    expect(serverRecoveryText).toContain('/@tg\\.com$/i');
    expect(serverRecoveryText).not.toContain('gatePassAuditEvents');

    expect(tgsViewText).toContain('authService.purgeAllTGsByHOD()');
    expect(tgsViewText).toContain('Delete All TGs');
    expect(tgsViewText).toContain('Confirm Permanent All-TG Deletion');
    expect(tgsViewText).toContain('DELETE ALL TGS');
    expect(hodShellText).toContain('allRequests={allRequests}');
  });
});

describe('15. Guard Role, QR Nonce Integrity & Gate Scan Security Contracts', () => {
  it('validates createGuardSchema rules (lowercase email, domain restrictions, password strength)', async () => {
    const { createGuardSchema } = await import('./src/types');

    expect(
      createGuardSchema.safeParse({
        fullName: 'Ramesh Kumar',
        email: '  Guard.Ramesh@Gmail.com ',
        password: 'StrongPassword@123',
      })
    ).toMatchObject({
      success: true,
      data: {
        fullName: 'Ramesh Kumar',
        email: 'guard.ramesh@gmail.com',
      },
    });

    // Rejects @sistec.com, @tg.com, and fixed HOD email
    expect(
      createGuardSchema.safeParse({
        fullName: 'Ramesh Kumar',
        email: 'guard@sistec.com',
        password: 'StrongPassword@123',
      }).success
    ).toBe(false);
    expect(
      createGuardSchema.safeParse({
        fullName: 'Ramesh Kumar',
        email: 'guard@tg.com',
        password: 'StrongPassword@123',
      }).success
    ).toBe(false);
    expect(
      createGuardSchema.safeParse({
        fullName: 'Ramesh Kumar',
        email: 'praneetsoni20480@gmail.com',
        password: 'StrongPassword@123',
      }).success
    ).toBe(false);

    // Rejects short name and weak password
    expect(
      createGuardSchema.safeParse({
        fullName: 'A',
        email: 'guard@gmail.com',
        password: 'StrongPassword@123',
      }).success
    ).toBe(false);
    expect(
      createGuardSchema.safeParse({
        fullName: 'Ramesh Kumar',
        email: 'guard@gmail.com',
        password: 'weakpass',
      }).success
    ).toBe(false);
  });

  it('parses GP1.<requestId>.<32-hex qrNonce> payloads strictly and compares nonces in constant time', async () => {
    const {
      generateQrNonce,
      buildGatePassQrPayload,
      parseGatePassQrPayload,
      constantTimeHexEqual,
    } = await import('./src/services/passService');

    const nonce = generateQrNonce();
    expect(nonce).toMatch(/^[a-f0-9]{32}$/);

    const payload = buildGatePassQrPayload('GP2026-12345', nonce);
    expect(payload).toBe(`GP1.GP2026-12345.${nonce}`);
    expect(parseGatePassQrPayload(payload)).toEqual({
      valid: true,
      requestId: 'GP2026-12345',
      qrNonce: nonce,
    });
    expect(parseGatePassQrPayload(`  ${payload}  `)).toEqual({
      valid: true,
      requestId: 'GP2026-12345',
      qrNonce: nonce,
    });

    // Rejects invalid prefix, wrong nonce length, uppercase hex, path traversal, or extra dots
    expect(parseGatePassQrPayload(`GP2.GP2026-12345.${nonce}`)).toMatchObject({ valid: false });
    expect(parseGatePassQrPayload('GP1.GP2026-12345.deadbeef')).toMatchObject({ valid: false });
    expect(parseGatePassQrPayload(`GP1.GP2026-12345.${nonce.toUpperCase()}`)).toMatchObject({ valid: false });
    expect(parseGatePassQrPayload(`GP1../secret.${nonce}`)).toMatchObject({ valid: false });
    expect(parseGatePassQrPayload(`GP1.GP2026-12345.${nonce}.extra`)).toMatchObject({ valid: false });
    expect(parseGatePassQrPayload('https://example.com/random-qr')).toMatchObject({ valid: false });

    expect(constantTimeHexEqual(nonce, nonce)).toBe(true);
    const flipped = `${nonce.slice(0, 31)}${nonce.endsWith('0') ? '1' : '0'}`;
    expect(constantTimeHexEqual(nonce, flipped)).toBe(false);
    expect(constantTimeHexEqual(nonce, 'short')).toBe(false);
  });

  it('enforces Guard RBAC, scoped single-doc pass reads, once-written qrNonce, and removes gateScans from rules & blueprint', () => {
    const typesText = fs.readFileSync(path.join(rootDir, 'src/types/index.ts'), 'utf8');

    expect(typesText).toContain("'GUARD'");
    expect(typesText).toContain("export type GateScanResult = 'VERIFIED' | 'REJECTED';");
    expect(typesText).not.toContain('GateScanRecord');

    // Rules checks for Guard role & strict isolation
    expect(rulesText).toContain('function isGuard()');
    expect(rulesText).toContain('function isGuardPhotoForActivePass(');
    expect(rulesText).not.toContain('isValidGateScan');
    expect(rulesText).not.toContain('match /gateScans/');
    expect(rulesText).toContain("data.role in ['HOD', 'TG', 'STUDENT', 'GUARD']");
    expect(rulesText).toContain("incoming().role == 'GUARD'");
    expect(rulesText).toContain("incoming().role in ['TG', 'STUDENT', 'GUARD']");

    // Guard may get individual gatePassRequests by ID, NOT list the whole collection
    const gatePassBlock = rulesText.match(/match \/gatePassRequests\/\{requestId\}[\s\S]*?\n    \}/)?.[0] || '';
    expect(gatePassBlock).toContain('allow get:');
    expect(gatePassBlock).toContain('isGuard()');
    const gatePassListBlock = gatePassBlock.match(/allow list:[\s\S]*?;/)?.[0] || '';
    expect(gatePassListBlock).not.toContain('isGuard()');

    // qrNonce is forbidden at student create & TG approve, required once as 32-hex on HOD approve
    expect(gatePassBlock).toContain("!('qrNonce' in incoming())");
    expect(gatePassBlock).toContain("!('qrNonce' in existing())");
    expect(gatePassBlock).toContain("incoming().qrNonce.matches('^[a-f0-9]{32}$')");

    // Blueprint parity
    expect(blueprint.entities.UserAccount.properties.role.enum).toContain('GUARD');
    expect(blueprint.entities.GateScan).toBeUndefined();
    expect(blueprint.firestore['/gateScans/{scanId}']).toBeUndefined();
  });
});

describe('16. HOD Override Activate (TG Absent) Rules & Schema Contract', () => {
  it('permits optional hodOverride boolean in isValidGatePassRequestUpdate and adds the strict HOD override branch', () => {
    expect(rulesText).toContain("isOptionalBool(data, 'hodOverride')");
    expect(rulesText).toContain('// Action: HOD Override Activate (TG absent: PENDING_TG -> APPROVED_ACTIVE)');

    const gatePassBlock = rulesText.match(/match \/gatePassRequests\/\{requestId\}[\s\S]*?\n    \}/)?.[0] || '';
    const overrideIdx = gatePassBlock.indexOf('// Action: HOD Override Activate');
    const expireIdx = gatePassBlock.indexOf('// Action: Expire Pass');
    expect(overrideIdx).toBeGreaterThan(-1);
    expect(expireIdx).toBeGreaterThan(overrideIdx);

    const overrideBranch = gatePassBlock.slice(overrideIdx, expireIdx);
    expect(overrideBranch).toContain('isHOD()');
    expect(overrideBranch).toContain("existing().status == 'PENDING_TG'");
    expect(overrideBranch).toContain("incoming().status == 'APPROVED_ACTIVE'");
    expect(overrideBranch).toContain('incoming().hodUid == request.auth.uid');
    expect(overrideBranch).toContain("incoming().hodDecision == 'APPROVED'");
    expect(overrideBranch).toContain('incoming().hodDecidedAt == request.time');
    expect(overrideBranch).toContain('incoming().passActivatedAt == request.time');
    expect(overrideBranch).toContain('incoming().hodOverride == true');
    expect(overrideBranch).toContain("!('qrNonce' in existing())");
    expect(overrideBranch).toContain("incoming().qrNonce.matches('^[a-f0-9]{32}$')");
    expect(overrideBranch).toContain("!('tgDecision' in existing())");
    expect(overrideBranch).toContain("!('tgDecision' in incoming())");
    expect(overrideBranch).toContain("'hodOverride'");
    expect(overrideBranch).toContain("'APPROVED_ACTIVE'");

    // studentRequestLocks update rule already permits HOD transitioning PENDING_TG -> APPROVED_ACTIVE
    const lockBlock = rulesText.match(/match \/studentRequestLocks\/\{uid\}[\s\S]*?\n    \}/)?.[0] || '';
    expect(lockBlock).toContain("existing().status in ['PENDING_TG', 'PENDING_HOD', 'APPROVED_ACTIVE']");
    expect(lockBlock).toContain("incoming().status == 'APPROVED_ACTIVE'");
  });
});

describe('17. Atomic TG Reject Purge Rules Contract', () => {
  it('allows assigned completed TG to atomically delete only PENDING_TG requests together with the matching studentRequestLock', () => {
    const lockBlock = rulesText.match(/match \/studentRequestLocks\/\{uid\}[\s\S]*?\n    \}/)?.[0] || '';
    const gatePassBlock = rulesText.match(/match \/gatePassRequests\/\{requestId\}[\s\S]*?\n    \}/)?.[0] || '';

    const lockDeleteBlock = lockBlock.match(/allow delete:[\s\S]*?;/)?.[0] || '';
    expect(lockDeleteBlock).toContain('isCompletedTG()');
    expect(lockDeleteBlock).toContain('existing().tgUid == request.auth.uid');
    expect(lockDeleteBlock).toContain("existing().status == 'PENDING_TG'");
    expect(lockDeleteBlock).toContain('!existsAfter(/databases/$(database)/documents/gatePassRequests/$(existing().activeRequestId))');

    const gatePassDeleteBlock = gatePassBlock.match(/allow delete:[\s\S]*?;/)?.[0] || '';
    expect(gatePassDeleteBlock).toContain('isHOD()');
    expect(gatePassDeleteBlock).toContain('isCompletedTG()');
    expect(gatePassDeleteBlock).toContain('existing().tgUid == request.auth.uid');
    expect(gatePassDeleteBlock).toContain("existing().status == 'PENDING_TG'");
    expect(gatePassDeleteBlock).toContain('!existsAfter(/databases/$(database)/documents/studentRequestLocks/$(existing().studentUid))');
  });
});



