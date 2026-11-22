export interface LegacyPhotoSource {
  photoData: string;
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  imageSizeBytes: number;
}

export type ProfileMigrationPlan =
  | {
      action: 'MIGRATE';
      studentUid: string;
      versionId: string;
      source: LegacyPhotoSource;
    }
  | {
      action: 'SKIP_ALREADY_VERSIONED';
      studentUid: string;
      existingVersionId: string;
    }
  | {
      action: 'SKIP_NO_INLINE_IMAGE';
      studentUid: string;
    };

export type RequestMigrationPlan =
  | {
      action: 'LINK_REQUEST';
      requestId: string;
      studentUid: string;
      versionId: string;
      needsPhotoVersionCreate: boolean;
      source?: LegacyPhotoSource;
    }
  | {
      action: 'SKIP_ALREADY_VERSIONED';
      requestId: string;
      existingVersionId: string;
    }
  | {
      action: 'SKIP_NO_PHOTO_SOURCE';
      requestId: string;
    };

export interface MigrationSummary {
  profilesScanned: number;
  profilesPlanned: number;
  profilesSkippedVersioned: number;
  profilesSkippedNoPhoto: number;
  requestsScanned: number;
  requestsPlanned: number;
  requestsSkippedVersioned: number;
  requestsSkippedNoPhoto: number;
  estimatedInlineBytesToRelocate: number;
}

const DATA_URL_REGEX = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i;

export function buildDeterministicMigratedVersionId(studentUid: string): string {
  const cleanUid = studentUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 100) || 'student';
  return `pv_mig_${cleanUid}`.slice(0, 120);
}

export function parseInlinePhotoDataUrl(value: unknown): LegacyPhotoSource | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 24 || trimmed.length > 900_000) return null;
  const match = DATA_URL_REGEX.exec(trimmed);
  if (!match) return null;
  const subtype = match[1].toLowerCase();
  const contentType: LegacyPhotoSource['contentType'] =
    subtype === 'png'
      ? 'image/png'
      : subtype === 'webp'
      ? 'image/webp'
      : 'image/jpeg';
  const b64 = match[2];
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const imageSizeBytes = Math.max(1, Math.floor((b64.length * 3) / 4) - padding);
  return {
    photoData: trimmed,
    contentType,
    imageSizeBytes,
  };
}

export function planStudentProfilePhotoMigration(
  docId: string,
  data: Record<string, unknown>
): ProfileMigrationPlan {
  const studentUid =
    typeof data.uid === 'string' && data.uid.trim() ? data.uid.trim() : docId;
  const existingVersionId =
    typeof data.photoVersionId === 'string' ? data.photoVersionId.trim() : '';

  if (existingVersionId) {
    return {
      action: 'SKIP_ALREADY_VERSIONED',
      studentUid,
      existingVersionId,
    };
  }

  const parsed = parseInlinePhotoDataUrl(data.photoUrl);
  if (!parsed) {
    return {
      action: 'SKIP_NO_INLINE_IMAGE',
      studentUid,
    };
  }

  return {
    action: 'MIGRATE',
    studentUid,
    versionId: buildDeterministicMigratedVersionId(studentUid),
    source: parsed,
  };
}

export function planGatePassPhotoMigration(
  docId: string,
  data: Record<string, unknown>,
  knownVersionByStudentUid: ReadonlyMap<string, string>
): RequestMigrationPlan {
  const existingVersionId =
    typeof data.photoVersionId === 'string' ? data.photoVersionId.trim() : '';
  if (existingVersionId) {
    return {
      action: 'SKIP_ALREADY_VERSIONED',
      requestId: docId,
      existingVersionId,
    };
  }

  const studentUid =
    typeof data.studentUid === 'string' ? data.studentUid.trim() : '';
  const knownVersion = studentUid ? knownVersionByStudentUid.get(studentUid) : undefined;
  const inlineSource = parseInlinePhotoDataUrl(data.photoUrl);

  if (knownVersion) {
    return {
      action: 'LINK_REQUEST',
      requestId: docId,
      studentUid,
      versionId: knownVersion,
      needsPhotoVersionCreate: false,
    };
  }

  if (studentUid && inlineSource) {
    return {
      action: 'LINK_REQUEST',
      requestId: docId,
      studentUid,
      versionId: buildDeterministicMigratedVersionId(studentUid),
      needsPhotoVersionCreate: true,
      source: inlineSource,
    };
  }

  return {
    action: 'SKIP_NO_PHOTO_SOURCE',
    requestId: docId,
  };
}

export function createEmptyMigrationSummary(): MigrationSummary {
  return {
    profilesScanned: 0,
    profilesPlanned: 0,
    profilesSkippedVersioned: 0,
    profilesSkippedNoPhoto: 0,
    requestsScanned: 0,
    requestsPlanned: 0,
    requestsSkippedVersioned: 0,
    requestsSkippedNoPhoto: 0,
    estimatedInlineBytesToRelocate: 0,
  };
}
