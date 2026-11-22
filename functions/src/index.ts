import * as admin from 'firebase-admin';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { z } from 'zod';

/**
 * SISTec Digital Gate Pass — Trusted Backend Cloud Functions
 *
 * DEPLOYMENT NOTE (SPARK FREE TIER):
 * Deploying Cloud Functions v2 requires Firebase Blaze billing.
 * Meanwhile, client-side HOD Firestore permanent purging + Express `/api/recovery/purge-auth-user`
 * serve Spark-compatible permanent deletion directly.
 */

const FIXED_HOD_EMAIL = 'praneetsoni20480@gmail.com';
const DATABASE_ID = 'ai-studio-gatepassmanageme-7a072f0f-ab23-4b32-8495-2f0917393bf8';
const REGION = 'asia-south1';

if (!admin.apps.length) {
  admin.initializeApp();
}

const adminAuth = getAuth();
const db = getFirestore(admin.app(), DATABASE_ID);

const purgeUserInputSchema = z.object({
  targetUid: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  expectedRole: z.enum(['STUDENT', 'TG']).optional(),
});

async function assertAuthorizedHOD(authContext: { uid: string; token?: Record<string, unknown> } | undefined) {
  if (!authContext?.uid) {
    throw new HttpsError('unauthenticated', 'Authentication required.');
  }

  const callerEmail = String(authContext.token?.email || '').trim().toLowerCase();
  const firebaseClaim = authContext.token?.firebase as { sign_in_provider?: string } | undefined;
  if (firebaseClaim?.sign_in_provider !== 'password' || authContext.token?.email_verified !== true) {
    throw new HttpsError(
      'permission-denied',
      'Only the authorized institutional HOD account may execute this operation.'
    );
  }

  const [primaryDoc, adminDoc, userDoc] = await Promise.all([
    db.collection('admins').doc('primary').get(),
    db.collection('admins').doc(authContext.uid).get(),
    db.collection('users').doc(authContext.uid).get(),
  ]);

  if (!userDoc.exists || userDoc.data()?.role !== 'HOD' || userDoc.data()?.accountStatus !== 'ACTIVE') {
    throw new HttpsError(
      'permission-denied',
      'Authoritative HOD admin record verification failed.'
    );
  }

  if (primaryDoc.exists) {
    const primaryUid = String(primaryDoc.data()?.uid || '').trim();
    const primaryEmail = String(primaryDoc.data()?.email || '').trim().toLowerCase();
    if (primaryUid !== authContext.uid || primaryEmail !== callerEmail) {
      throw new HttpsError(
        'permission-denied',
        'Only the active authoritative institutional HOD account may execute this operation.'
      );
    }
  } else if (callerEmail !== FIXED_HOD_EMAIL || !adminDoc.exists) {
    throw new HttpsError(
      'permission-denied',
      'Authoritative HOD admin record verification failed.'
    );
  }

  return {
    hodUid: authContext.uid,
    hodName: String(userDoc.data()?.displayName || 'HOD'),
  };
}

async function executePermanentUserPurge(params: {
  hodUid: string;
  hodName: string;
  targetUid: string;
  forcedRole?: 'STUDENT' | 'TG';
}) {
  const { hodUid, hodName, targetUid, forcedRole } = params;

  if (targetUid === hodUid) {
    throw new HttpsError('failed-precondition', 'Cannot delete the HOD administrator account.');
  }

  const targetUserRef = db.collection('users').doc(targetUid);
  const targetUserSnap = await targetUserRef.get();
  if (!targetUserSnap.exists) {
    throw new HttpsError('not-found', 'Target user record does not exist.');
  }

  const targetData = targetUserSnap.data()!;
  const targetRole = String(targetData.role || '');
  if (targetRole !== 'STUDENT' && targetRole !== 'TG') {
    throw new HttpsError('failed-precondition', 'Only Student or TG accounts may be purged.');
  }
  if (forcedRole && targetRole !== forcedRole) {
    throw new HttpsError('failed-precondition', `Target account role mismatch. Expected ${forcedRole}.`);
  }

  const targetLoginId = String(targetData.loginId || '').trim().toLowerCase();
  const targetName = String(targetData.displayName || '');

  // Delete Firebase Auth account permanently
  try {
    await adminAuth.deleteUser(targetUid);
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code !== 'auth/user-not-found') {
      throw err;
    }
  }

  const refsToDelete = new Map<string, FirebaseFirestore.DocumentReference>();
  refsToDelete.set(targetUserRef.path, targetUserRef);

  const [invitesByUid, invitesByLogin, challengesSnap] = await Promise.all([
    db.collection('invites').where('claimedByUid', '==', targetUid).get(),
    targetLoginId
      ? db.collection('invites').where('loginId', '==', targetLoginId).get()
      : Promise.resolve(null),
    db.collection('recoveryChallenges').where('uid', '==', targetUid).get(),
  ]);

  invitesByUid.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));
  invitesByLogin?.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));
  challengesSnap.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));

  if (targetRole === 'STUDENT') {
    const [profileSnap, lockSnap, reqSnap] = await Promise.all([
      db.collection('studentProfiles').doc(targetUid).get(),
      db.collection('studentRequestLocks').doc(targetUid).get(),
      db.collection('gatePassRequests').where('studentUid', '==', targetUid).get(),
    ]);
    if (profileSnap.exists) refsToDelete.set(profileSnap.ref.path, profileSnap.ref);
    if (lockSnap.exists) refsToDelete.set(lockSnap.ref.path, lockSnap.ref);
    reqSnap.docs.forEach((d) => refsToDelete.set(d.ref.path, d.ref));
  } else {
    const [tgProfileSnap, tgDirSnap, tgReqSnap] = await Promise.all([
      db.collection('tgProfiles').doc(targetUid).get(),
      db.collection('tgDirectory').doc(targetUid).get(),
      db.collection('gatePassRequests').where('tgUid', '==', targetUid).get(),
    ]);
    if (tgProfileSnap.exists) refsToDelete.set(tgProfileSnap.ref.path, tgProfileSnap.ref);
    if (tgDirSnap.exists) refsToDelete.set(tgDirSnap.ref.path, tgDirSnap.ref);
    tgReqSnap.docs.forEach((d) => {
      if (d.data()?.status === 'PENDING_TG') {
        refsToDelete.set(d.ref.path, d.ref);
        const sUid = String(d.data()?.studentUid || '').trim();
        if (sUid) {
          const lockRef = db.collection('studentRequestLocks').doc(sUid);
          refsToDelete.set(lockRef.path, lockRef);
        }
      }
    });
  }

  const allRefs = Array.from(refsToDelete.values());
  let batch = db.batch();
  let count = 0;

  for (const ref of allRefs) {
    batch.delete(ref);
    count += 1;
    if (count >= 400) {
      await batch.commit();
      batch = db.batch();
      count = 0;
    }
  }

  const auditId = `audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  batch.set(db.collection('gatePassAuditEvents').doc(auditId), {
    id: auditId,
    requestId: targetUid,
    actorUid: hodUid,
    actorRole: 'HOD',
    actorName: hodName.slice(0, 100),
    action: targetRole === 'STUDENT' ? 'STUDENT_PURGED' : 'TG_PURGED',
    timestamp: FieldValue.serverTimestamp(),
    metadata: {
      targetUid,
      targetRole,
      targetName,
      targetLoginId,
      purgedFirestoreDocs: allRefs.length,
      authDeleted: true,
    },
  });

  await batch.commit();

  return {
    success: true,
    targetUid,
    targetRole,
    purgedFirestoreDocs: allRefs.length,
    authDeleted: true,
  };
}

export const ping = onCall({ region: REGION }, async () => {
  return {
    status: 'ok',
    serverTime: Date.now(),
    institution: 'Sagar Institute of Science and Technology (SISTec), Bhopal',
  };
});

/**
 * Privileged HOD-only Permanent Student / TG Purge (Auth + all Firestore records)
 */
export const hodPurgeUserAccount = onCall({ region: REGION }, async (request) => {
  const { hodUid, hodName } = await assertAuthorizedHOD(request.auth);
  const parsed = purgeUserInputSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', 'Invalid target UID or role.');
  }
  return executePermanentUserPurge({
    hodUid,
    hodName,
    targetUid: parsed.data.targetUid,
    forcedRole: parsed.data.expectedRole,
  });
});

/**
 * Privileged HOD-only Teacher Guardian Permanent Purge
 */
export const hodDeleteTgAccount = onCall({ region: REGION }, async (request) => {
  const { hodUid, hodName } = await assertAuthorizedHOD(request.auth);
  const parsed = purgeUserInputSchema.safeParse(request.data);
  if (!parsed.success) {
    throw new HttpsError('invalid-argument', 'Invalid TG UID.');
  }
  return executePermanentUserPurge({
    hodUid,
    hodName,
    targetUid: parsed.data.targetUid,
    forcedRole: 'TG',
  });
});
