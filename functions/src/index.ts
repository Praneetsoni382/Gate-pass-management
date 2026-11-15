import * as admin from 'firebase-admin';
import * as functions from 'firebase-functions';

// Initialize Admin SDK once in trusted server environment
if (!admin.apps.length) {
  admin.initializeApp();
}

export const db = admin.firestore();
export const auth = admin.auth();
export const storage = admin.storage();

/**
 * SISTec Digital Gate Pass — Cloud Functions
 * Trusted server endpoints for role enforcement, transactional locking,
 * and server-authoritative 30-minute pass expiry.
 */

// Placeholder exports to be expanded in Phase 2-5
export const ping = functions.https.onCall(async (data, context) => {
  return { 
    status: 'ok', 
    serverTime: admin.firestore.Timestamp.now().toMillis(),
    institution: 'Sagar Institute of Science and Technology (SISTec), Bhopal'
  };
});

