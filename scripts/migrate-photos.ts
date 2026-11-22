/**
 * Non-Destructive Resumable Photograph Migration Script
 *
 * Moves legacy inline Base64 `photoUrl` payloads from `studentProfiles` and historical
 * `gatePassRequests` into versioned `studentPhotoVersions/{versionId}` documents.
 *
 * Safety defaults:
 * - Runs in `--dry-run` mode by default (zero database writes).
 * - Requires explicit `--execute` flag to write any changes.
 * - Preserves existing `photoUrl` fields unless `--clear-inline-photo` is explicitly passed.
 * - Supports `--resume-after=<docId>` and `--batch-size=<1..100>` for safe chunked execution.
 *
 * Usage:
 *   npx tsx scripts/migrate-photos.ts --dry-run
 *   npx tsx scripts/migrate-photos.ts --execute --batch-size=25
 *   npx tsx scripts/migrate-photos.ts --execute --resume-after=<lastDocId> --clear-inline-photo
 */

import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { getAdminServices } from '../server/adminFirebase';
import {
  createEmptyMigrationSummary,
  planGatePassPhotoMigration,
  planStudentProfilePhotoMigration,
} from '../src/utils/photoMigration';

interface CliOptions {
  execute: boolean;
  clearInlinePhoto: boolean;
  batchSize: number;
  resumeAfterProfileId: string | null;
  resumeAfterRequestId: string | null;
}

function parseCliArgs(argv: string[]): CliOptions {
  let execute = false;
  let clearInlinePhoto = false;
  let batchSize = 25;
  let resumeAfterProfileId: string | null = null;
  let resumeAfterRequestId: string | null = null;

  for (const arg of argv) {
    if (arg === '--execute') execute = true;
    else if (arg === '--dry-run') execute = false;
    else if (arg === '--clear-inline-photo') clearInlinePhoto = true;
    else if (arg.startsWith('--batch-size=')) {
      const parsed = Number(arg.slice('--batch-size='.length));
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 100) {
        batchSize = Math.floor(parsed);
      }
    } else if (arg.startsWith('--resume-after=')) {
      resumeAfterProfileId = arg.slice('--resume-after='.length).trim() || null;
    } else if (arg.startsWith('--resume-after-request=')) {
      resumeAfterRequestId = arg.slice('--resume-after-request='.length).trim() || null;
    }
  }

  return {
    execute,
    clearInlinePhoto,
    batchSize,
    resumeAfterProfileId,
    resumeAfterRequestId,
  };
}

async function runMigration() {
  const opts = parseCliArgs(process.argv.slice(2));
  const admin = getAdminServices();
  if (!admin.ok) {
    console.error(`[migrate-photos] Aborted: ${admin.message}`);
    process.exitCode = 1;
    return;
  }

  const { db } = admin;
  const summary = createEmptyMigrationSummary();
  const knownVersions = new Map<string, string>();

  console.log(
    JSON.stringify({
      stage: 'START',
      mode: opts.execute ? 'EXECUTE' : 'DRY_RUN',
      clearInlinePhoto: opts.clearInlinePhoto,
      batchSize: opts.batchSize,
      resumeAfterProfileId: opts.resumeAfterProfileId,
      resumeAfterRequestId: opts.resumeAfterRequestId,
    })
  );

  // Phase 1: Migrate studentProfiles -> studentPhotoVersions
  let lastProfileId = opts.resumeAfterProfileId;
  while (true) {
    let q = db
      .collection('studentProfiles')
      .orderBy(FieldPath.documentId())
      .limit(opts.batchSize);
    if (lastProfileId) {
      q = q.startAfter(lastProfileId);
    }

    const snap = await q.get();
    if (snap.empty) break;

    const batch = opts.execute ? db.batch() : null;
    let writesInBatch = 0;

    for (const docSnap of snap.docs) {
      lastProfileId = docSnap.id;
      summary.profilesScanned += 1;

      const data = docSnap.data() as Record<string, unknown>;
      const plan = planStudentProfilePhotoMigration(docSnap.id, data);

      if (plan.action === 'SKIP_ALREADY_VERSIONED') {
        summary.profilesSkippedVersioned += 1;
        knownVersions.set(plan.studentUid, plan.existingVersionId);
        continue;
      }

      if (plan.action === 'SKIP_NO_INLINE_IMAGE') {
        summary.profilesSkippedNoPhoto += 1;
        continue;
      }

      summary.profilesPlanned += 1;
      summary.estimatedInlineBytesToRelocate += plan.source.imageSizeBytes;
      knownVersions.set(plan.studentUid, plan.versionId);

      if (batch) {
        const versionRef = db.collection('studentPhotoVersions').doc(plan.versionId);
        const existingVersionSnap = await versionRef.get();
        if (!existingVersionSnap.exists) {
          batch.set(versionRef, {
            versionId: plan.versionId,
            studentUid: plan.studentUid,
            photoData: plan.source.photoData,
            contentType: plan.source.contentType,
            imageSizeBytes: plan.source.imageSizeBytes,
            width: 320,
            height: 240,
            createdAt: FieldValue.serverTimestamp(),
          });
          writesInBatch += 1;
        }

        const profileUpdate: Record<string, unknown> = {
          photoVersionId: plan.versionId,
          photoUpdatedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        };
        if (opts.clearInlinePhoto) {
          profileUpdate.photoUrl = FieldValue.delete();
        }
        batch.update(docSnap.ref, profileUpdate);
        writesInBatch += 1;
      }
    }

    if (batch && writesInBatch > 0) {
      await batch.commit();
    }

    console.log(
      JSON.stringify({
        stage: 'PROFILES_CHECKPOINT',
        lastProfileId,
        profilesScanned: summary.profilesScanned,
        profilesPlanned: summary.profilesPlanned,
      })
    );

    if (snap.docs.length < opts.batchSize) break;
  }

  // Phase 2: Link historical gatePassRequests to photoVersionId
  let lastRequestId = opts.resumeAfterRequestId;
  while (true) {
    let q = db
      .collection('gatePassRequests')
      .orderBy(FieldPath.documentId())
      .limit(opts.batchSize);
    if (lastRequestId) {
      q = q.startAfter(lastRequestId);
    }

    const snap = await q.get();
    if (snap.empty) break;

    const batch = opts.execute ? db.batch() : null;
    let writesInBatch = 0;

    for (const docSnap of snap.docs) {
      lastRequestId = docSnap.id;
      summary.requestsScanned += 1;

      const data = docSnap.data() as Record<string, unknown>;
      const plan = planGatePassPhotoMigration(docSnap.id, data, knownVersions);

      if (plan.action === 'SKIP_ALREADY_VERSIONED') {
        summary.requestsSkippedVersioned += 1;
        continue;
      }
      if (plan.action === 'SKIP_NO_PHOTO_SOURCE') {
        summary.requestsSkippedNoPhoto += 1;
        continue;
      }

      summary.requestsPlanned += 1;
      knownVersions.set(plan.studentUid, plan.versionId);
      if (plan.source) {
        summary.estimatedInlineBytesToRelocate += plan.source.imageSizeBytes;
      }

      if (batch) {
        if (plan.needsPhotoVersionCreate && plan.source) {
          const versionRef = db.collection('studentPhotoVersions').doc(plan.versionId);
          const existingSnap = await versionRef.get();
          if (!existingSnap.exists) {
            batch.set(versionRef, {
              versionId: plan.versionId,
              studentUid: plan.studentUid,
              photoData: plan.source.photoData,
              contentType: plan.source.contentType,
              imageSizeBytes: plan.source.imageSizeBytes,
              width: 320,
              height: 240,
              createdAt: FieldValue.serverTimestamp(),
            });
            writesInBatch += 1;
          }
        }

        const reqUpdate: Record<string, unknown> = {
          photoVersionId: plan.versionId,
          updatedAt: FieldValue.serverTimestamp(),
        };
        if (opts.clearInlinePhoto) {
          reqUpdate.photoUrl = FieldValue.delete();
        }
        batch.update(docSnap.ref, reqUpdate);
        writesInBatch += 1;
      }
    }

    if (batch && writesInBatch > 0) {
      await batch.commit();
    }

    console.log(
      JSON.stringify({
        stage: 'REQUESTS_CHECKPOINT',
        lastRequestId,
        requestsScanned: summary.requestsScanned,
        requestsPlanned: summary.requestsPlanned,
      })
    );

    if (snap.docs.length < opts.batchSize) break;
  }

  console.log(
    JSON.stringify({
      stage: 'COMPLETE',
      mode: opts.execute ? 'EXECUTE' : 'DRY_RUN',
      summary,
    })
  );
}

void runMigration();
