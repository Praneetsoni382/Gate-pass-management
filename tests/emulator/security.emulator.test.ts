import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { deleteObject, getBytes, ref as storageRef, uploadBytes } from 'firebase/storage';

const hasEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const rootDir = process.cwd();

function parseHostPort(value: string | undefined, defaultHost: string, defaultPort: number) {
  if (!value) return { host: defaultHost, port: defaultPort };
  const [host, portStr] = value.split(':');
  return {
    host: host || defaultHost,
    port: Number(portStr || defaultPort) || defaultPort,
  };
}

describe.skipIf(!hasEmulator)(
  'Firebase Emulator 30-Attack Security & Concurrency Suite (Firestore + Storage Rules)',
  () => {
    let testEnv: RulesTestEnvironment;

    const HOD_UID = 'hod_uid_1';
    const HOD_EMAIL = 'praneetsoni20480@gmail.com';
    const TG1_UID = 'tg_uid_1';
    const TG2_UID = 'tg_uid_2';
    const STU1_UID = 'stu_uid_1';
    const STU2_UID = 'stu_uid_2';
    const DISABLED_STU_UID = 'stu_disabled_1';
    const DISABLED_TG_UID = 'tg_disabled_1';
    const GUARD_UID = 'guard_uid_1';
    const DISABLED_GUARD_UID = 'guard_disabled_1';
    const BATCH_ACTIVE_ID = 'batch_2025_29';
    const BATCH_ARCHIVED_ID = 'batch_2021_25';

    const passwordClaims = (email: string, verified = true) => ({
      email,
      email_verified: verified,
      firebase: { sign_in_provider: 'password' },
    });

    beforeAll(async () => {
      const fsEp = parseHostPort(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1', 8080);
      const stEp = parseHostPort(process.env.FIREBASE_STORAGE_EMULATOR_HOST, '127.0.0.1', 9199);

      testEnv = await initializeTestEnvironment({
        projectId: 'ai-studio-project-gatepass',
        firestore: {
          host: fsEp.host,
          port: fsEp.port,
          rules: fs.readFileSync(path.join(rootDir, 'firestore.rules'), 'utf8'),
        },
        storage: {
          host: stEp.host,
          port: stEp.port,
          rules: fs.readFileSync(path.join(rootDir, 'storage.rules'), 'utf8'),
        },
      });
    });

    afterAll(async () => {
      if (testEnv) {
        await testEnv.cleanup();
      }
    });

    beforeEach(async () => {
      await testEnv.clearFirestore();
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        const now = Timestamp.now();

        await setDoc(doc(db, 'admins', HOD_UID), {
          uid: HOD_UID,
          email: HOD_EMAIL,
          createdAt: now,
        });

        await setDoc(doc(db, 'users', HOD_UID), {
          uid: HOD_UID,
          loginId: HOD_EMAIL,
          role: 'HOD',
          displayName: 'Dr. HOD Admin',
          accountStatus: 'ACTIVE',
          profileCompleted: true,
          mustChangePassword: false,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'batches', BATCH_ACTIVE_ID), {
          id: BATCH_ACTIVE_ID,
          name: '2025-29',
          academicYear: '2025-2029',
          departmentId: 'CSE',
          status: 'ACTIVE',
          createdBy: HOD_UID,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'batches', BATCH_ARCHIVED_ID), {
          id: BATCH_ARCHIVED_ID,
          name: '2021-25',
          academicYear: '2021-2025',
          departmentId: 'CSE',
          status: 'ARCHIVED',
          createdBy: HOD_UID,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'users', TG1_UID), {
          uid: TG1_UID,
          loginId: 'sharma1234@tg.com',
          role: 'TG',
          displayName: 'Prof. Sharma',
          accountStatus: 'ACTIVE',
          profileCompleted: true,
          mustChangePassword: false,
          recoveryEmail: 'sharma.personal@gmail.com',
          recoveryEmailVerified: true,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'tgDirectory', TG1_UID), {
          uid: TG1_UID,
          fullName: 'Prof. Sharma',
          department: 'CSE',
          assignedBatchIds: [BATCH_ACTIVE_ID],
          active: true,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'users', TG2_UID), {
          uid: TG2_UID,
          loginId: 'verma5678@tg.com',
          role: 'TG',
          displayName: 'Prof. Verma',
          accountStatus: 'ACTIVE',
          profileCompleted: true,
          mustChangePassword: false,
          recoveryEmail: 'verma.personal@gmail.com',
          recoveryEmailVerified: true,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'tgDirectory', TG2_UID), {
          uid: TG2_UID,
          fullName: 'Prof. Verma',
          department: 'CSE',
          assignedBatchIds: [BATCH_ACTIVE_ID],
          active: true,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'users', DISABLED_TG_UID), {
          uid: DISABLED_TG_UID,
          loginId: 'oldtg9999@tg.com',
          role: 'TG',
          displayName: 'Disabled TG',
          accountStatus: 'DISABLED',
          profileCompleted: true,
          mustChangePassword: false,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'tgDirectory', DISABLED_TG_UID), {
          uid: DISABLED_TG_UID,
          fullName: 'Disabled TG',
          department: 'CSE',
          assignedBatchIds: [BATCH_ACTIVE_ID],
          active: false,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'users', STU1_UID), {
          uid: STU1_UID,
          loginId: 'aarav1111@sistec.com',
          role: 'STUDENT',
          displayName: 'Aarav Patel',
          accountStatus: 'ACTIVE',
          profileCompleted: true,
          mustChangePassword: false,
          recoveryEmail: 'aarav.personal@gmail.com',
          recoveryEmailVerified: true,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'studentProfiles', STU1_UID), {
          uid: STU1_UID,
          loginId: 'aarav1111@sistec.com',
          fullName: 'Aarav Patel',
          contactNumber: '9876543210',
          branch: 'CSE',
          batchId: BATCH_ACTIVE_ID,
          batchName: '2025-29',
          assignedTgUid: TG1_UID,
          assignedTgName: 'Prof. Sharma',
          parentContact: '9876543211',
          photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          recoveryEmail: 'aarav.personal@gmail.com',
          recoveryEmailVerified: true,
          profileCompletedAt: now,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'users', STU2_UID), {
          uid: STU2_UID,
          loginId: 'diya2222@sistec.com',
          role: 'STUDENT',
          displayName: 'Diya Singh',
          accountStatus: 'ACTIVE',
          profileCompleted: false,
          mustChangePassword: false,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'users', DISABLED_STU_UID), {
          uid: DISABLED_STU_UID,
          loginId: 'blocked3333@sistec.com',
          role: 'STUDENT',
          displayName: 'Blocked Student',
          accountStatus: 'DISABLED',
          profileCompleted: true,
          mustChangePassword: false,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'users', GUARD_UID), {
          uid: GUARD_UID,
          loginId: 'gate.guard@gmail.com',
          role: 'GUARD',
          displayName: 'Main Gate Guard',
          accountStatus: 'ACTIVE',
          profileCompleted: true,
          mustChangePassword: false,
          createdBy: HOD_UID,
          createdAt: now,
          updatedAt: now,
        });

        await setDoc(doc(db, 'users', DISABLED_GUARD_UID), {
          uid: DISABLED_GUARD_UID,
          loginId: 'old.guard@gmail.com',
          role: 'GUARD',
          displayName: 'Disabled Guard',
          accountStatus: 'DISABLED',
          profileCompleted: true,
          mustChangePassword: false,
          createdBy: HOD_UID,
          createdAt: now,
          updatedAt: now,
        });
      });
    });

    it('1–4. Blocks role escalation, auth-provider bypass, disabled account access, and student profile tampering', async () => {
      const stuDb = testEnv.authenticatedContext(STU1_UID, passwordClaims('aarav1111@sistec.com')).firestore();
      const stu2Db = testEnv.authenticatedContext(STU2_UID, passwordClaims('diya2222@sistec.com')).firestore();
      const disabledStuDb = testEnv
        .authenticatedContext(DISABLED_STU_UID, passwordClaims('blocked3333@sistec.com'))
        .firestore();
      const googleStuDb = testEnv
        .authenticatedContext(STU1_UID, {
          email: 'aarav1111@sistec.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        })
        .firestore();

      // Attack 1: Student cannot modify their role to HOD
      await assertFails(
        updateDoc(doc(stuDb, 'users', STU1_UID), {
          role: 'HOD',
          updatedAt: serverTimestamp(),
        })
      );

      // Attack 2: Non-password provider rejected
      await assertFails(getDoc(doc(googleStuDb, 'studentProfiles', STU1_UID)));

      // Attack 3: Disabled student cannot read protected collections
      await assertFails(getDoc(doc(disabledStuDb, 'batches', BATCH_ACTIVE_ID)));
      await assertFails(getDoc(doc(disabledStuDb, 'tgDirectory', TG1_UID)));

      // Attack 4: Student 2 cannot spoof loginId, institutional recovery email, archived batch, or wrong TG name during profile create
      await assertFails(
        setDoc(doc(stu2Db, 'studentProfiles', STU2_UID), {
          uid: STU2_UID,
          loginId: 'aarav1111@sistec.com', // spoofed loginId
          fullName: 'Diya Singh',
          contactNumber: '9876543222',
          branch: 'CSE',
          batchId: BATCH_ACTIVE_ID,
          batchName: '2025-29',
          assignedTgUid: TG1_UID,
          assignedTgName: 'Prof. Sharma',
          parentContact: '9876543223',
          photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          recoveryEmail: 'diya@gmail.com',
          recoveryEmailVerified: true,
          profileCompletedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Archived batch rejected
      await assertFails(
        setDoc(doc(stu2Db, 'studentProfiles', STU2_UID), {
          uid: STU2_UID,
          loginId: 'diya2222@sistec.com',
          fullName: 'Diya Singh',
          contactNumber: '9876543222',
          branch: 'CSE',
          batchId: BATCH_ARCHIVED_ID,
          batchName: '2021-25',
          assignedTgUid: TG1_UID,
          assignedTgName: 'Prof. Sharma',
          parentContact: '9876543223',
          photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          recoveryEmail: 'diya@gmail.com',
          recoveryEmailVerified: true,
          profileCompletedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Disabled TG rejected
      await assertFails(
        setDoc(doc(stu2Db, 'studentProfiles', STU2_UID), {
          uid: STU2_UID,
          loginId: 'diya2222@sistec.com',
          fullName: 'Diya Singh',
          contactNumber: '9876543222',
          branch: 'CSE',
          batchId: BATCH_ACTIVE_ID,
          batchName: '2025-29',
          assignedTgUid: DISABLED_TG_UID,
          assignedTgName: 'Disabled TG',
          parentContact: '9876543223',
          photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          recoveryEmail: 'diya@gmail.com',
          recoveryEmailVerified: true,
          profileCompletedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Valid student profile create succeeds
      await assertSucceeds(
        setDoc(doc(stu2Db, 'studentProfiles', STU2_UID), {
          uid: STU2_UID,
          loginId: 'diya2222@sistec.com',
          fullName: 'Diya Singh',
          contactNumber: '9876543222',
          branch: 'CSE',
          batchId: BATCH_ACTIVE_ID,
          batchName: '2025-29',
          assignedTgUid: TG1_UID,
          assignedTgName: 'Prof. Sharma',
          parentContact: '9876543223',
          photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          recoveryEmail: 'diya.personal@gmail.com',
          recoveryEmailVerified: true,
          profileCompletedAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    });

    it('5–14. Blocks identity spoofing, TG reassignment, lockless bypass, double submit, self-approval, cross-TG access, audit forgery, and preserves real 30-min workflow', async () => {
      const stu1Db = testEnv.authenticatedContext(STU1_UID, passwordClaims('aarav1111@sistec.com')).firestore();
      const tg1Db = testEnv.authenticatedContext(TG1_UID, passwordClaims('sharma1234@tg.com')).firestore();
      const tg2Db = testEnv.authenticatedContext(TG2_UID, passwordClaims('verma5678@tg.com')).firestore();
      const disabledTgDb = testEnv
        .authenticatedContext(DISABLED_TG_UID, passwordClaims('oldtg9999@tg.com'))
        .firestore();
      const hodDb = testEnv.authenticatedContext(HOD_UID, passwordClaims(HOD_EMAIL, true)).firestore();

      const passId = 'GP2026-AABB1122';

      // Attack: Student cannot create request WITHOUT atomic lock
      await assertFails(
        setDoc(doc(stu1Db, 'gatePassRequests', passId), {
          id: passId,
          gatePassNo: passId,
          studentUid: STU1_UID,
          studentName: 'Aarav Patel',
          studentLoginId: 'aarav1111@sistec.com',
          branch: 'CSE',
          academicBatch: '2025-29',
          parentContact: '9876543211',
          photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          reason: 'Medical clinic visit',
          status: 'PENDING_TG',
          tgUid: TG1_UID,
          tgName: 'Prof. Sharma',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Attack: Student cannot reroute request to TG2 instead of assigned TG1
      await assertFails(
        runTransaction(stu1Db, async (tx) => {
          tx.set(doc(stu1Db, 'gatePassRequests', passId), {
            id: passId,
            gatePassNo: passId,
            studentUid: STU1_UID,
            studentName: 'Aarav Patel',
            studentLoginId: 'aarav1111@sistec.com',
            branch: 'CSE',
            academicBatch: '2025-29',
            parentContact: '9876543211',
            photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
            reason: 'Medical clinic visit',
            status: 'PENDING_TG',
            tgUid: TG2_UID,
            tgName: 'Prof. Verma',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(stu1Db, 'studentRequestLocks', STU1_UID), {
            studentUid: STU1_UID,
            activeRequestId: passId,
            status: 'PENDING_TG',
            tgUid: TG2_UID,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      // Attack: Client reads and writes to gatePassAuditEvents are completely denied
      await assertFails(getDoc(doc(stu1Db, 'gatePassAuditEvents', 'audit_fake_1')));
      await assertFails(getDoc(doc(hodDb, 'gatePassAuditEvents', 'audit_fake_1')));
      await assertFails(
        setDoc(doc(stu1Db, 'gatePassAuditEvents', 'audit_fake_1'), {
          id: 'audit_fake_1',
          requestId: passId,
          actorUid: STU1_UID,
          actorRole: 'STUDENT',
          actorName: 'Aarav Patel',
          action: 'HOD_APPROVED',
          timestamp: serverTimestamp(),
        })
      );
      await assertFails(
        setDoc(doc(hodDb, 'gatePassAuditEvents', 'audit_fake_hod'), {
          id: 'audit_fake_hod',
          requestId: passId,
          actorUid: HOD_UID,
          actorRole: 'HOD',
          actorName: 'Dr. HOD Admin',
          action: 'HOD_APPROVED',
          timestamp: serverTimestamp(),
        })
      );

      // Legitimate Student Atomic Transaction: Request + Lock succeed together (zero audit writes)
      await assertSucceeds(
        runTransaction(stu1Db, async (tx) => {
          tx.set(doc(stu1Db, 'gatePassRequests', passId), {
            id: passId,
            gatePassNo: passId,
            studentUid: STU1_UID,
            studentName: 'Aarav Patel',
            studentLoginId: 'aarav1111@sistec.com',
            branch: 'CSE',
            academicBatch: '2025-29',
            parentContact: '9876543211',
            photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
            reason: 'Medical clinic visit with parent',
            status: 'PENDING_TG',
            tgUid: TG1_UID,
            tgName: 'Prof. Sharma',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(stu1Db, 'studentRequestLocks', STU1_UID), {
            studentUid: STU1_UID,
            activeRequestId: passId,
            status: 'PENDING_TG',
            tgUid: TG1_UID,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      // Attack: Duplicate concurrent request fails because studentRequestLocks/{STU1_UID} already exists
      await assertFails(
        runTransaction(stu1Db, async (tx) => {
          tx.set(doc(stu1Db, 'gatePassRequests', 'GP2026-CCDD3344'), {
            id: 'GP2026-CCDD3344',
            gatePassNo: 'GP2026-CCDD3344',
            studentUid: STU1_UID,
            studentName: 'Aarav Patel',
            studentLoginId: 'aarav1111@sistec.com',
            branch: 'CSE',
            academicBatch: '2025-29',
            parentContact: '9876543211',
            photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
            reason: 'Duplicate request attempt',
            status: 'PENDING_TG',
            tgUid: TG1_UID,
            tgName: 'Prof. Sharma',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(stu1Db, 'studentRequestLocks', STU1_UID), {
            studentUid: STU1_UID,
            activeRequestId: 'GP2026-CCDD3344',
            status: 'PENDING_TG',
            tgUid: TG1_UID,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      // Attack: Unrelated TG2 & Disabled TG cannot read or approve STU1's pass
      await assertFails(getDoc(doc(tg2Db, 'gatePassRequests', passId)));
      await assertFails(getDoc(doc(disabledTgDb, 'gatePassRequests', passId)));
      await assertFails(getDoc(doc(tg2Db, 'studentProfiles', STU1_UID)));
      await assertFails(
        updateDoc(doc(tg2Db, 'gatePassRequests', passId), {
          status: 'PENDING_HOD',
          tgDecision: 'APPROVED',
          tgDecidedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Attack: Student cannot self-approve own pass
      await assertFails(
        updateDoc(doc(stu1Db, 'gatePassRequests', passId), {
          status: 'PENDING_HOD',
          tgDecision: 'APPROVED',
          tgDecidedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Legitimate Assigned TG1 approves atomically
      await assertSucceeds(
        runTransaction(tg1Db, async (tx) => {
          tx.update(doc(tg1Db, 'gatePassRequests', passId), {
            status: 'PENDING_HOD',
            tgDecision: 'APPROVED',
            tgDecidedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.update(doc(tg1Db, 'studentRequestLocks', STU1_UID), {
            status: 'PENDING_HOD',
            updatedAt: serverTimestamp(),
          });
        })
      );

      // Attack: TG1 cannot perform HOD final approval
      await assertFails(
        runTransaction(tg1Db, async (tx) => {
          tx.update(doc(tg1Db, 'gatePassRequests', passId), {
            status: 'APPROVED_ACTIVE',
            hodUid: TG1_UID,
            hodName: 'Fake HOD',
            hodDecision: 'APPROVED',
            hodDecidedAt: serverTimestamp(),
            passActivatedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.update(doc(tg1Db, 'studentRequestLocks', STU1_UID), {
            status: 'APPROVED_ACTIVE',
            passActivatedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      // Legitimate HOD final approval with server-enforced request.time
      await assertSucceeds(
        runTransaction(hodDb, async (tx) => {
          tx.update(doc(hodDb, 'gatePassRequests', passId), {
            status: 'APPROVED_ACTIVE',
            hodUid: HOD_UID,
            hodName: 'Dr. HOD Admin',
            hodDecision: 'APPROVED',
            hodDecidedAt: serverTimestamp(),
            passActivatedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.update(doc(hodDb, 'studentRequestLocks', STU1_UID), {
            status: 'APPROVED_ACTIVE',
            passActivatedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      // Attack: Student cannot delete lock or expire pass BEFORE 30 minutes elapse
      await assertFails(deleteDoc(doc(stu1Db, 'studentRequestLocks', STU1_UID)));
      await assertFails(
        runTransaction(stu1Db, async (tx) => {
          tx.update(doc(stu1Db, 'gatePassRequests', passId), {
            status: 'EXPIRED',
            updatedAt: serverTimestamp(),
          });
          tx.delete(doc(stu1Db, 'studentRequestLocks', STU1_UID));
        })
      );

      // Simulate 31 minutes past passActivatedAt, then Student expires pass + frees lock atomically
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adminDb = ctx.firestore();
        const past31m = Timestamp.fromMillis(Date.now() - 31 * 60 * 1000);
        await updateDoc(doc(adminDb, 'gatePassRequests', passId), { passActivatedAt: past31m });
        await updateDoc(doc(adminDb, 'studentRequestLocks', STU1_UID), { passActivatedAt: past31m });
      });

      await assertSucceeds(
        runTransaction(stu1Db, async (tx) => {
          tx.update(doc(stu1Db, 'gatePassRequests', passId), {
            status: 'EXPIRED',
            updatedAt: serverTimestamp(),
          });
          tx.delete(doc(stu1Db, 'studentRequestLocks', STU1_UID));
        })
      );

      // Audit logs remain completely locked down (read, update, delete denied)
      await assertFails(updateDoc(doc(hodDb, 'gatePassAuditEvents', 'audit_hod_1'), { action: 'REQUEST_CREATED' }));
      await assertFails(deleteDoc(doc(hodDb, 'gatePassAuditEvents', 'audit_hod_1')));
    });

    it('15–22. Locks down notifications, devices, recovery internal collections, bounded queries & Storage photo rules', async () => {
      const stu1Ctx = testEnv.authenticatedContext(STU1_UID, passwordClaims('aarav1111@sistec.com'));
      const stu2Ctx = testEnv.authenticatedContext(STU2_UID, passwordClaims('diya2222@sistec.com'));
      const hodCtx = testEnv.authenticatedContext(HOD_UID, passwordClaims(HOD_EMAIL, true));

      const stu1Db = stu1Ctx.firestore();
      const stu2Db = stu2Ctx.firestore();

      // Server-only collections are completely inaccessible to clients
      await assertFails(setDoc(doc(stu1Db, 'recoveryRateLimits', 'rl_1'), { count: 0 }));
      await assertFails(setDoc(doc(stu1Db, 'recoveryChallenges', 'rc_1'), { used: false }));
      await assertFails(setDoc(doc(stu1Db, 'notificationEventLocks', 'ev_1'), { id: 'ev_1' }));
      await assertFails(setDoc(doc(stu1Db, 'notifications', 'notif_1'), { recipientUserId: STU2_UID }));
      await assertFails(setDoc(doc(stu1Db, 'notificationDevices', 'dev_1'), { userId: STU1_UID }));

      // Bounded queries succeed within authorized scope
      await assertSucceeds(
        getDocs(query(collection(stu1Db, 'gatePassRequests'), where('studentUid', '==', STU1_UID), limit(50)))
      );

      // Storage privacy: Owner uploads valid <1MB JPEG, another student cannot read/write/overwrite; HOD can read
      const validJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      const stu1PhotoRef = storageRef(stu1Ctx.storage(), `students/${STU1_UID}/profile_photo.jpg`);
      const stu2OnStu1Ref = storageRef(stu2Ctx.storage(), `students/${STU1_UID}/profile_photo.jpg`);
      const hodOnStu1Ref = storageRef(hodCtx.storage(), `students/${STU1_UID}/profile_photo.jpg`);

      await assertSucceeds(uploadBytes(stu1PhotoRef, validJpeg, { contentType: 'image/jpeg' }));
      await assertSucceeds(getBytes(stu1PhotoRef));
      await assertSucceeds(getBytes(hodOnStu1Ref));
      await assertFails(getBytes(stu2OnStu1Ref));
      await assertFails(uploadBytes(stu2OnStu1Ref, validJpeg, { contentType: 'image/jpeg' }));
      await assertFails(deleteObject(stu1PhotoRef));

      // Non-image content-type and invalid filename rejected
      const badTypeRef = storageRef(stu1Ctx.storage(), `students/${STU1_UID}/payload.html`);
      await assertFails(uploadBytes(badTypeRef, validJpeg, { contentType: 'text/html' }));

      // Batch deletion: Student and TG denied; HOD allowed
      const tg1Db = testEnv.authenticatedContext(TG1_UID, passwordClaims('sharma1234@tg.com')).firestore();
      const hodDb = hodCtx.firestore();
      await assertFails(deleteDoc(doc(stu1Db, 'batches', BATCH_ARCHIVED_ID)));
      await assertFails(deleteDoc(doc(tg1Db, 'batches', BATCH_ARCHIVED_ID)));
      await assertSucceeds(deleteDoc(doc(hodDb, 'batches', BATCH_ARCHIVED_ID)));
    });

    it('23–26. Enforces studentPhotoVersions access control, immutability, HOD-only delete, and photoVersionId profile creation', async () => {
      const stu1Db = testEnv.authenticatedContext(STU1_UID, passwordClaims('aarav1111@sistec.com')).firestore();
      const stu2Db = testEnv.authenticatedContext(STU2_UID, passwordClaims('diya2222@sistec.com')).firestore();
      const tg1Db = testEnv.authenticatedContext(TG1_UID, passwordClaims('sharma1234@tg.com')).firestore();
      const tg2Db = testEnv.authenticatedContext(TG2_UID, passwordClaims('verma5678@tg.com')).firestore();
      const hodDb = testEnv.authenticatedContext(HOD_UID, passwordClaims(HOD_EMAIL, true)).firestore();

      const stu2PhotoId = `pv_${STU2_UID}_1`;

      // Attack: Student 1 (already profileCompleted=true) cannot overwrite or create photo version for Student 2
      await assertFails(
        setDoc(doc(stu1Db, 'studentPhotoVersions', stu2PhotoId), {
          versionId: stu2PhotoId,
          studentUid: STU2_UID,
          photoData: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          contentType: 'image/jpeg',
          imageSizeBytes: 512,
          width: 320,
          height: 240,
          createdAt: serverTimestamp(),
        })
      );

      // Legitimate onboarding: Student 2 atomically creates studentPhotoVersions + studentProfiles referencing photoVersionId
      await assertSucceeds(
        runTransaction(stu2Db, async (tx) => {
          tx.set(doc(stu2Db, 'studentPhotoVersions', stu2PhotoId), {
            versionId: stu2PhotoId,
            studentUid: STU2_UID,
            photoData: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
            contentType: 'image/jpeg',
            imageSizeBytes: 512,
            width: 320,
            height: 240,
            createdAt: serverTimestamp(),
          });
          tx.set(doc(stu2Db, 'studentProfiles', STU2_UID), {
            uid: STU2_UID,
            loginId: 'diya2222@sistec.com',
            fullName: 'Diya Singh',
            contactNumber: '9876543222',
            branch: 'CSE',
            batchId: BATCH_ACTIVE_ID,
            batchName: '2025-29',
            assignedTgUid: TG1_UID,
            assignedTgName: 'Prof. Sharma',
            parentContact: '9876543223',
            photoVersionId: stu2PhotoId,
            photoUpdatedAt: serverTimestamp(),
            recoveryEmail: 'diya.personal@gmail.com',
            recoveryEmailVerified: true,
            profileCompletedAt: serverTimestamp(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      // Access checks: owner, assigned TG1, and HOD can read; unrelated Student 1 and TG2 cannot
      await assertSucceeds(getDoc(doc(stu2Db, 'studentPhotoVersions', stu2PhotoId)));
      await assertSucceeds(getDoc(doc(tg1Db, 'studentPhotoVersions', stu2PhotoId)));
      await assertSucceeds(getDoc(doc(hodDb, 'studentPhotoVersions', stu2PhotoId)));
      await assertFails(getDoc(doc(stu1Db, 'studentPhotoVersions', stu2PhotoId)));
      await assertFails(getDoc(doc(tg2Db, 'studentPhotoVersions', stu2PhotoId)));

      // Immutability & delete restrictions
      await assertFails(updateDoc(doc(stu2Db, 'studentPhotoVersions', stu2PhotoId), { imageSizeBytes: 999 }));
      await assertFails(deleteDoc(doc(stu2Db, 'studentPhotoVersions', stu2PhotoId)));
      await assertFails(deleteDoc(doc(tg1Db, 'studentPhotoVersions', stu2PhotoId)));
      await assertSucceeds(deleteDoc(doc(hodDb, 'studentPhotoVersions', stu2PhotoId)));
    });

    it('27–33. Enforces Guard RBAC, QR nonce integrity, scoped active-pass photo reads, and immutable gateScans', async () => {
      const stu1Db = testEnv.authenticatedContext(STU1_UID, passwordClaims('aarav1111@sistec.com')).firestore();
      const tg1Db = testEnv.authenticatedContext(TG1_UID, passwordClaims('sharma1234@tg.com')).firestore();
      const hodDb = testEnv.authenticatedContext(HOD_UID, passwordClaims(HOD_EMAIL, true)).firestore();
      const guardDb = testEnv.authenticatedContext(GUARD_UID, passwordClaims('gate.guard@gmail.com')).firestore();
      const disabledGuardDb = testEnv
        .authenticatedContext(DISABLED_GUARD_UID, passwordClaims('old.guard@gmail.com'))
        .firestore();

      // Attack 27: Non-HOD cannot create a GUARD user document
      await assertFails(
        setDoc(doc(stu1Db, 'users', 'rogue_guard_1'), {
          uid: 'rogue_guard_1',
          loginId: 'rogue.guard@gmail.com',
          role: 'GUARD',
          displayName: 'Rogue Guard',
          accountStatus: 'ACTIVE',
          profileCompleted: true,
          mustChangePassword: false,
          createdBy: STU1_UID,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // HOD creates a GUARD user document
      await assertSucceeds(
        setDoc(doc(hodDb, 'users', 'guard_new_1'), {
          uid: 'guard_new_1',
          loginId: 'night.guard@gmail.com',
          role: 'GUARD',
          displayName: 'Night Shift Guard',
          accountStatus: 'ACTIVE',
          profileCompleted: true,
          mustChangePassword: false,
          createdBy: HOD_UID,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Guard cannot self-escalate or modify own user doc
      await assertFails(
        updateDoc(doc(guardDb, 'users', GUARD_UID), {
          role: 'HOD',
          updatedAt: serverTimestamp(),
        })
      );

      // Seed photo version + active pass with qrNonce
      const stu1PhotoId = `pv_${STU1_UID}_1`;
      const passId = 'GP2026-GUARD11';
      const validNonce = '0123456789abcdef0123456789abcdef';

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        const now = Timestamp.now();
        await setDoc(doc(db, 'studentPhotoVersions', stu1PhotoId), {
          versionId: stu1PhotoId,
          studentUid: STU1_UID,
          photoData: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
          contentType: 'image/jpeg',
          imageSizeBytes: 512,
          width: 320,
          height: 240,
          createdAt: now,
        });
      });

      // Attack 28: Student cannot set qrNonce on request creation
      await assertFails(
        runTransaction(stu1Db, async (tx) => {
          tx.set(doc(stu1Db, 'gatePassRequests', passId), {
            id: passId,
            gatePassNo: passId,
            studentUid: STU1_UID,
            studentName: 'Aarav Patel',
            studentLoginId: 'aarav1111@sistec.com',
            branch: 'CSE',
            academicBatch: '2025-29',
            parentContact: '9876543211',
            photoVersionId: stu1PhotoId,
            photoUrl: '',
            reason: 'Emergency dental appointment',
            status: 'PENDING_TG',
            tgUid: TG1_UID,
            tgName: 'Prof. Sharma',
            qrNonce: validNonce,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(stu1Db, 'studentRequestLocks', STU1_UID), {
            studentUid: STU1_UID,
            activeRequestId: passId,
            status: 'PENDING_TG',
            tgUid: TG1_UID,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      // Update student profile to use photoVersionId for this pass
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await updateDoc(doc(db, 'studentProfiles', STU1_UID), {
          photoVersionId: stu1PhotoId,
          photoUrl: '',
        });
      });

      // Student creates valid PENDING_TG pass, TG approves to PENDING_HOD
      await assertSucceeds(
        runTransaction(stu1Db, async (tx) => {
          tx.set(doc(stu1Db, 'gatePassRequests', passId), {
            id: passId,
            gatePassNo: passId,
            studentUid: STU1_UID,
            studentName: 'Aarav Patel',
            studentLoginId: 'aarav1111@sistec.com',
            branch: 'CSE',
            academicBatch: '2025-29',
            parentContact: '9876543211',
            photoVersionId: stu1PhotoId,
            photoUrl: '',
            reason: 'Emergency dental appointment',
            status: 'PENDING_TG',
            tgUid: TG1_UID,
            tgName: 'Prof. Sharma',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(stu1Db, 'studentRequestLocks', STU1_UID), {
            studentUid: STU1_UID,
            activeRequestId: passId,
            status: 'PENDING_TG',
            tgUid: TG1_UID,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      await assertSucceeds(
        runTransaction(tg1Db, async (tx) => {
          tx.update(doc(tg1Db, 'gatePassRequests', passId), {
            status: 'PENDING_HOD',
            tgDecision: 'APPROVED',
            tgDecidedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.update(doc(tg1Db, 'studentRequestLocks', STU1_UID), {
            status: 'PENDING_HOD',
            updatedAt: serverTimestamp(),
          });
        })
      );

      // Attack 29: Guard cannot read student photo before pass is APPROVED_ACTIVE
      await assertFails(getDoc(doc(guardDb, 'studentPhotoVersions', stu1PhotoId)));

      // HOD approves pass and attaches 32-char hex qrNonce
      await assertSucceeds(
        runTransaction(hodDb, async (tx) => {
          tx.update(doc(hodDb, 'gatePassRequests', passId), {
            status: 'APPROVED_ACTIVE',
            hodUid: HOD_UID,
            hodName: 'Dr. HOD Admin',
            hodDecision: 'APPROVED',
            hodDecidedAt: serverTimestamp(),
            passActivatedAt: serverTimestamp(),
            qrNonce: validNonce,
            updatedAt: serverTimestamp(),
          });
          tx.update(doc(hodDb, 'studentRequestLocks', STU1_UID), {
            status: 'APPROVED_ACTIVE',
            passActivatedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      // Attack 30: Active Guard can `get` pass by ID and `get` active-pass photo, CANNOT `list` passes or read studentProfiles
      await assertSucceeds(getDoc(doc(guardDb, 'gatePassRequests', passId)));
      await assertSucceeds(getDoc(doc(guardDb, 'studentPhotoVersions', stu1PhotoId)));
      await assertFails(getDocs(query(collection(guardDb, 'gatePassRequests'), limit(10))));
      await assertFails(getDoc(doc(guardDb, 'studentProfiles', STU1_UID)));
      await assertFails(
        updateDoc(doc(guardDb, 'gatePassRequests', passId), {
          status: 'EXPIRED',
          updatedAt: serverTimestamp(),
        })
      );

      // Attack 31: Disabled Guard cannot read passes
      await assertFails(getDoc(doc(disabledGuardDb, 'gatePassRequests', passId)));

      // Attack 32: gateScans is completely denied (read and write) for every role under default-deny
      const sampleScanPayload = {
        requestId: passId,
        guardUid: GUARD_UID,
        guardName: 'Main Gate Guard',
        result: 'VERIFIED',
        reason: 'Active gate pass verified',
        scannedAt: serverTimestamp(),
      };
      await assertFails(setDoc(doc(guardDb, 'gateScans', 'scan_guard_1'), sampleScanPayload));
      await assertFails(setDoc(doc(disabledGuardDb, 'gateScans', 'scan_disabled_1'), {
        ...sampleScanPayload,
        guardUid: DISABLED_GUARD_UID,
      }));
      await assertFails(setDoc(doc(stu1Db, 'gateScans', 'scan_stu_1'), {
        ...sampleScanPayload,
        guardUid: STU1_UID,
      }));
      await assertFails(setDoc(doc(tg1Db, 'gateScans', 'scan_tg_1'), {
        ...sampleScanPayload,
        guardUid: TG1_UID,
      }));
      await assertFails(setDoc(doc(hodDb, 'gateScans', 'scan_hod_1'), sampleScanPayload));

      await assertFails(getDoc(doc(hodDb, 'gateScans', 'scan_valid_1')));
      await assertFails(getDocs(query(collection(hodDb, 'gateScans'), limit(10))));
      await assertFails(getDoc(doc(guardDb, 'gateScans', 'scan_valid_1')));
      await assertFails(getDoc(doc(stu1Db, 'gateScans', 'scan_valid_1')));
      await assertFails(getDoc(doc(tg1Db, 'gateScans', 'scan_valid_1')));

      // Attack 33: gatePassAuditEvents is completely denied (read and write) for every role under default-deny
      const sampleAuditPayload = {
        requestId: passId,
        actorUid: HOD_UID,
        actorRole: 'HOD',
        action: 'PASS_APPROVED',
        timestamp: serverTimestamp(),
      };
      await assertFails(setDoc(doc(hodDb, 'gatePassAuditEvents', 'audit_hod_1'), sampleAuditPayload));
      await assertFails(setDoc(doc(tg1Db, 'gatePassAuditEvents', 'audit_tg_1'), sampleAuditPayload));
      await assertFails(setDoc(doc(stu1Db, 'gatePassAuditEvents', 'audit_stu_1'), sampleAuditPayload));
      await assertFails(setDoc(doc(guardDb, 'gatePassAuditEvents', 'audit_guard_1'), sampleAuditPayload));
      await assertFails(getDoc(doc(hodDb, 'gatePassAuditEvents', 'audit_hod_1')));
      await assertFails(getDocs(query(collection(hodDb, 'gatePassAuditEvents'), limit(10))));
    });

    it('34. Enforces HOD Override Activate (PENDING_TG -> APPROVED_ACTIVE) rules and blocks unauthorized overrides', async () => {
      const stu1Db = testEnv.authenticatedContext(STU1_UID, passwordClaims('aarav1111@sistec.com')).firestore();
      const tg1Db = testEnv.authenticatedContext(TG1_UID, passwordClaims('sharma1234@tg.com')).firestore();
      const hodDb = testEnv.authenticatedContext(HOD_UID, passwordClaims(HOD_EMAIL, true)).firestore();
      const guardDb = testEnv.authenticatedContext(GUARD_UID, passwordClaims('gate.guard@gmail.com')).firestore();

      const passId = 'GP2026-OVRD1122';
      const validNonce = 'abcdef0123456789abcdef0123456789';

      await assertSucceeds(
        runTransaction(stu1Db, async (tx) => {
          tx.set(doc(stu1Db, 'gatePassRequests', passId), {
            id: passId,
            gatePassNo: passId,
            studentUid: STU1_UID,
            studentName: 'Aarav Patel',
            studentLoginId: 'aarav1111@sistec.com',
            branch: 'CSE',
            academicBatch: '2025-29',
            parentContact: '9876543211',
            photoUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
            reason: 'Urgent family appointment',
            status: 'PENDING_TG',
            tgUid: TG1_UID,
            tgName: 'Prof. Sharma',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          tx.set(doc(stu1Db, 'studentRequestLocks', STU1_UID), {
            studentUid: STU1_UID,
            activeRequestId: passId,
            status: 'PENDING_TG',
            tgUid: TG1_UID,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      // TG, Student, and Guard cannot perform HOD override activate
      for (const actorDb of [tg1Db, stu1Db, guardDb]) {
        await assertFails(
          runTransaction(actorDb, async (tx) => {
            tx.update(doc(actorDb, 'gatePassRequests', passId), {
              status: 'APPROVED_ACTIVE',
              hodUid: HOD_UID,
              hodName: 'Dr. HOD Admin',
              hodDecision: 'APPROVED',
              hodDecidedAt: serverTimestamp(),
              passActivatedAt: serverTimestamp(),
              qrNonce: validNonce,
              hodOverride: true,
              updatedAt: serverTimestamp(),
            });
            tx.update(doc(actorDb, 'studentRequestLocks', STU1_UID), {
              status: 'APPROVED_ACTIVE',
              passActivatedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          })
        );
      }

      // HOD cannot activate PENDING_TG without hodOverride: true
      await assertFails(
        runTransaction(hodDb, async (tx) => {
          tx.update(doc(hodDb, 'gatePassRequests', passId), {
            status: 'APPROVED_ACTIVE',
            hodUid: HOD_UID,
            hodName: 'Dr. HOD Admin',
            hodDecision: 'APPROVED',
            hodDecidedAt: serverTimestamp(),
            passActivatedAt: serverTimestamp(),
            qrNonce: validNonce,
            updatedAt: serverTimestamp(),
          });
          tx.update(doc(hodDb, 'studentRequestLocks', STU1_UID), {
            status: 'APPROVED_ACTIVE',
            passActivatedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      // HOD cannot set tgDecision during override activate
      await assertFails(
        runTransaction(hodDb, async (tx) => {
          tx.update(doc(hodDb, 'gatePassRequests', passId), {
            status: 'APPROVED_ACTIVE',
            tgDecision: 'APPROVED',
            hodUid: HOD_UID,
            hodName: 'Dr. HOD Admin',
            hodDecision: 'APPROVED',
            hodDecidedAt: serverTimestamp(),
            passActivatedAt: serverTimestamp(),
            qrNonce: validNonce,
            hodOverride: true,
            updatedAt: serverTimestamp(),
          });
          tx.update(doc(hodDb, 'studentRequestLocks', STU1_UID), {
            status: 'APPROVED_ACTIVE',
            passActivatedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );

      // HOD override activate succeeds atomically with valid payload and matching lock
      await assertSucceeds(
        runTransaction(hodDb, async (tx) => {
          tx.update(doc(hodDb, 'gatePassRequests', passId), {
            status: 'APPROVED_ACTIVE',
            hodUid: HOD_UID,
            hodName: 'Dr. HOD Admin',
            hodDecision: 'APPROVED',
            hodDecidedAt: serverTimestamp(),
            passActivatedAt: serverTimestamp(),
            qrNonce: validNonce,
            hodOverride: true,
            updatedAt: serverTimestamp(),
          });
          tx.update(doc(hodDb, 'studentRequestLocks', STU1_UID), {
            status: 'APPROVED_ACTIVE',
            passActivatedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        })
      );
    });
  }
);
