"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.hodDeleteTgAccount = exports.hodResetUserPassword = exports.ping = void 0;
const admin = require("firebase-admin");
const auth_1 = require("firebase-admin/auth");
const firestore_1 = require("firebase-admin/firestore");
const https_1 = require("firebase-functions/v2/https");
const zod_1 = require("zod");
/**
 * SISTec Digital Gate Pass — Trusted Backend Cloud Functions
 *
 * DEPLOYMENT NOTE (SPARK FREE TIER):
 * Deploying Cloud Functions v2 (and Cloud Build / Artifact Registry) requires
 * Firebase Blaze billing. On Spark Free Tier, these privileged HOD callables are
 * NOT deployed and are surfaced transparently as Spark-blocked operations in the UI.
 * Meanwhile, OTP recovery email verification and institutional forgot-password
 * reset flows are served by the Spark-compatible Node.js Express server (`/server.ts`).
 */
const FIXED_HOD_EMAIL = 'praneetsoni20480@gmail.com';
const DATABASE_ID = 'ai-studio-gatepassmanageme-7a072f0f-ab23-4b32-8495-2f0917393bf8';
const REGION = 'asia-south1';
if (!admin.apps.length) {
    admin.initializeApp();
}
const adminAuth = (0, auth_1.getAuth)();
const db = (0, firestore_1.getFirestore)(admin.app(), DATABASE_ID);
const resetPasswordInputSchema = zod_1.z.object({
    targetUid: zod_1.z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
    newPassword: zod_1.z
        .string()
        .min(8)
        .max(128)
        .regex(/[A-Z]/)
        .regex(/[0-9]/)
        .regex(/[^A-Za-z0-9]/),
    expectedRole: zod_1.z.enum(['STUDENT', 'TG']),
});
const deleteTgInputSchema = zod_1.z.object({
    targetUid: zod_1.z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
});
async function assertAuthorizedHOD(authContext) {
    if (!authContext?.uid) {
        throw new https_1.HttpsError('unauthenticated', 'Authentication required.');
    }
    const callerEmail = String(authContext.token?.email || '').trim().toLowerCase();
    const firebaseClaim = authContext.token?.firebase;
    if (callerEmail !== FIXED_HOD_EMAIL || firebaseClaim?.sign_in_provider !== 'password') {
        throw new https_1.HttpsError('permission-denied', 'Only the authorized institutional HOD account may execute this operation.');
    }
    const [adminDoc, userDoc] = await Promise.all([
        db.collection('admins').doc(authContext.uid).get(),
        db.collection('users').doc(authContext.uid).get(),
    ]);
    if (!adminDoc.exists || !userDoc.exists || userDoc.data()?.role !== 'HOD') {
        throw new https_1.HttpsError('permission-denied', 'Authoritative HOD admin record verification failed.');
    }
    return {
        hodUid: authContext.uid,
        hodName: String(userDoc.data()?.displayName || 'HOD'),
    };
}
exports.ping = (0, https_1.onCall)({ region: REGION }, async () => {
    return {
        status: 'ok',
        serverTime: Date.now(),
        institution: 'Sagar Institute of Science and Technology (SISTec), Bhopal',
    };
});
/**
 * Privileged HOD-only Firebase Authentication Password Reset (Student or TG)
 */
exports.hodResetUserPassword = (0, https_1.onCall)({ region: REGION }, async (request) => {
    const { hodUid, hodName } = await assertAuthorizedHOD(request.auth);
    const parsed = resetPasswordInputSchema.safeParse(request.data);
    if (!parsed.success) {
        throw new https_1.HttpsError('invalid-argument', 'Invalid target UID or weak password format.');
    }
    const { targetUid, newPassword, expectedRole } = parsed.data;
    if (targetUid === hodUid) {
        throw new https_1.HttpsError('failed-precondition', 'HOD password must be changed via HOD Email Recovery.');
    }
    const targetUserRef = db.collection('users').doc(targetUid);
    const targetUserSnap = await targetUserRef.get();
    if (!targetUserSnap.exists) {
        throw new https_1.HttpsError('not-found', 'Target user record does not exist.');
    }
    const targetData = targetUserSnap.data();
    if (targetData.role !== expectedRole) {
        throw new https_1.HttpsError('failed-precondition', `Target account role mismatch. Expected ${expectedRole}.`);
    }
    await adminAuth.updateUser(targetUid, { password: newPassword });
    await adminAuth.revokeRefreshTokens(targetUid);
    const auditId = `audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const batch = db.batch();
    batch.update(targetUserRef, {
        updatedAt: firestore_1.FieldValue.serverTimestamp(),
    });
    batch.set(db.collection('gatePassAuditEvents').doc(auditId), {
        id: auditId,
        requestId: targetUid,
        actorUid: hodUid,
        actorRole: 'HOD',
        actorName: hodName.slice(0, 100),
        action: 'HOD_PASSWORD_RESET',
        timestamp: firestore_1.FieldValue.serverTimestamp(),
        metadata: {
            targetUid,
            targetRole: expectedRole,
            targetLoginId: String(targetData.loginId || ''),
            tokensRevoked: true,
        },
    });
    await batch.commit();
    return {
        success: true,
        targetUid,
        targetRole: expectedRole,
        tokensRevoked: true,
    };
});
/**
 * Privileged HOD-only Teacher Guardian Account Deletion / Soft-Deactivation
 */
exports.hodDeleteTgAccount = (0, https_1.onCall)({ region: REGION }, async (request) => {
    const { hodUid, hodName } = await assertAuthorizedHOD(request.auth);
    const parsed = deleteTgInputSchema.safeParse(request.data);
    if (!parsed.success) {
        throw new https_1.HttpsError('invalid-argument', 'Invalid TG UID.');
    }
    const { targetUid } = parsed.data;
    if (targetUid === hodUid) {
        throw new https_1.HttpsError('failed-precondition', 'Cannot delete the HOD administrator account.');
    }
    const targetUserRef = db.collection('users').doc(targetUid);
    const targetUserSnap = await targetUserRef.get();
    if (!targetUserSnap.exists) {
        throw new https_1.HttpsError('not-found', 'Target TG user record does not exist.');
    }
    const targetData = targetUserSnap.data();
    if (targetData.role !== 'TG') {
        throw new https_1.HttpsError('failed-precondition', 'Target user is not a Teacher Guardian.');
    }
    // Delete Firebase Auth account so no active Auth credential remains behind
    try {
        await adminAuth.deleteUser(targetUid);
    }
    catch (err) {
        const code = err?.code;
        if (code !== 'auth/user-not-found') {
            throw err;
        }
    }
    const auditId = `audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const batch = db.batch();
    // Preserve historical records & references while marking account DISABLED/inactive
    batch.update(targetUserRef, {
        accountStatus: 'DISABLED',
        updatedAt: firestore_1.FieldValue.serverTimestamp(),
    });
    const tgDirRef = db.collection('tgDirectory').doc(targetUid);
    const tgDirSnap = await tgDirRef.get();
    if (tgDirSnap.exists) {
        batch.update(tgDirRef, {
            active: false,
            updatedAt: firestore_1.FieldValue.serverTimestamp(),
        });
    }
    batch.set(db.collection('gatePassAuditEvents').doc(auditId), {
        id: auditId,
        requestId: targetUid,
        actorUid: hodUid,
        actorRole: 'HOD',
        actorName: hodName.slice(0, 100),
        action: 'TG_DELETED',
        timestamp: firestore_1.FieldValue.serverTimestamp(),
        metadata: {
            targetUid,
            targetName: String(targetData.displayName || ''),
            targetLoginId: String(targetData.loginId || ''),
            authDeleted: true,
            historicalRecordsPreserved: true,
        },
    });
    await batch.commit();
    return {
        success: true,
        targetUid,
        authDeleted: true,
    };
});
//# sourceMappingURL=index.js.map