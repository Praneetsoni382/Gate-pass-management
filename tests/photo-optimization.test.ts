import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetDoc = vi.fn();

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    getDoc: (...args: unknown[]) => mockGetDoc(...args),
    doc: (...args: unknown[]) => ({ path: args.slice(1).join('/') }),
    serverTimestamp: () => 'SERVER_TS',
  };
});

import {
  clearPhotoCache,
  estimateBase64ByteLength,
  getCachedPhotoUrl,
  getPhotoCacheSize,
  getPhotoUrl,
  isLegacyImageDataUrl,
  isValidJpegDataUrl,
  MAX_PHOTO_CACHE_ENTRIES,
  MAX_PHOTO_DATA_URL_LENGTH,
  seedPhotoCache,
} from '../src/services/photoService';
import {
  buildDeterministicMigratedVersionId,
  parseInlinePhotoDataUrl,
  planGatePassPhotoMigration,
  planStudentProfilePhotoMigration,
} from '../src/utils/photoMigration';

const SAMPLE_JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';

describe('Photo Optimization, LRU Cache, Deduplication & Resumable Migration', () => {
  beforeEach(() => {
    clearPhotoCache();
    mockGetDoc.mockReset();
  });

  it('bounds the in-memory photo cache at 120 entries and evicts the least recently used entry', () => {
    expect(MAX_PHOTO_CACHE_ENTRIES).toBe(120);
    for (let i = 0; i < MAX_PHOTO_CACHE_ENTRIES; i++) {
      seedPhotoCache(`pv_stu_${i}`, SAMPLE_JPEG);
    }
    expect(getPhotoCacheSize()).toBe(MAX_PHOTO_CACHE_ENTRIES);

    // Access entry 0 so entry 1 becomes least-recently-used
    expect(getCachedPhotoUrl('pv_stu_0')).toBe(SAMPLE_JPEG);

    // Inserting one entry past capacity should evict pv_stu_1 while keeping pv_stu_0
    const overflowKey = `pv_stu_${MAX_PHOTO_CACHE_ENTRIES}`;
    seedPhotoCache(overflowKey, SAMPLE_JPEG);
    expect(getPhotoCacheSize()).toBe(MAX_PHOTO_CACHE_ENTRIES);
    expect(getCachedPhotoUrl('pv_stu_0')).toBe(SAMPLE_JPEG);
    expect(getCachedPhotoUrl('pv_stu_1')).toBeUndefined();
    expect(getCachedPhotoUrl(overflowKey)).toBe(SAMPLE_JPEG);
  });

  it('deduplicates concurrent Firestore photo reads for the same photoVersionId and caches result', async () => {
    mockGetDoc.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                exists: () => true,
                data: () => ({ photoData: SAMPLE_JPEG }),
              }),
            15
          )
        )
    );

    const [a, b, c] = await Promise.all([
      getPhotoUrl({ photoVersionId: 'pv_shared_1' }),
      getPhotoUrl({ photoVersionId: 'pv_shared_1' }),
      getPhotoUrl({ photoVersionId: 'pv_shared_1' }),
    ]);

    expect(a).toBe(SAMPLE_JPEG);
    expect(b).toBe(SAMPLE_JPEG);
    expect(c).toBe(SAMPLE_JPEG);
    expect(mockGetDoc).toHaveBeenCalledTimes(1);

    // Subsequent call hits memory cache without Firestore read
    const d = await getPhotoUrl({ photoVersionId: 'pv_shared_1' });
    expect(d).toBe(SAMPLE_JPEG);
    expect(mockGetDoc).toHaveBeenCalledTimes(1);
  });

  it('falls back cleanly to legacy inline photoUrl when photoVersionId is missing or unreadable', async () => {
    mockGetDoc.mockResolvedValue({ exists: () => false, data: () => undefined });

    const fromMissingVersion = await getPhotoUrl({
      photoVersionId: 'pv_missing_1',
      legacyPhotoUrl: SAMPLE_JPEG,
    });
    expect(fromMissingVersion).toBe(SAMPLE_JPEG);

    const legacyOnly = await getPhotoUrl({ legacyPhotoUrl: SAMPLE_JPEG });
    expect(legacyOnly).toBe(SAMPLE_JPEG);
    expect(mockGetDoc).toHaveBeenCalledTimes(1);
  });

  it('validates JPEG data URLs and byte lengths under document safety caps', () => {
    expect(isValidJpegDataUrl(SAMPLE_JPEG)).toBe(true);
    expect(isLegacyImageDataUrl('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==')).toBe(true);
    expect(isValidJpegDataUrl('https://evil.example.com/photo.jpg')).toBe(false);
    expect(estimateBase64ByteLength(SAMPLE_JPEG)).toBeGreaterThan(0);
    expect(MAX_PHOTO_DATA_URL_LENGTH).toBeLessThanOrEqual(135_000);
  });

  it('plans non-destructive, idempotent photo migrations for profiles and historical requests', () => {
    // 1. Already versioned profile is skipped
    expect(
      planStudentProfilePhotoMigration('stu_1', {
        uid: 'stu_1',
        photoVersionId: 'pv_existing_1',
        photoUrl: SAMPLE_JPEG,
      })
    ).toEqual({
      action: 'SKIP_ALREADY_VERSIONED',
      studentUid: 'stu_1',
      existingVersionId: 'pv_existing_1',
    });

    // 2. Legacy inline profile plans migration with deterministic version ID
    const profPlan = planStudentProfilePhotoMigration('stu_2', {
      uid: 'stu_2',
      photoUrl: SAMPLE_JPEG,
    });
    expect(profPlan.action).toBe('MIGRATE');
    if (profPlan.action === 'MIGRATE') {
      expect(profPlan.versionId).toBe(buildDeterministicMigratedVersionId('stu_2'));
      expect(profPlan.source.contentType).toBe('image/jpeg');
    }

    // 3. Request linked cleanly to known migrated profile version without duplicating version doc
    const knownMap = new Map<string, string>([['stu_2', buildDeterministicMigratedVersionId('stu_2')]]);
    const reqPlan = planGatePassPhotoMigration(
      'GP2026-AAA11111',
      { studentUid: 'stu_2', photoUrl: SAMPLE_JPEG },
      knownMap
    );
    expect(reqPlan).toEqual({
      action: 'LINK_REQUEST',
      requestId: 'GP2026-AAA11111',
      studentUid: 'stu_2',
      versionId: buildDeterministicMigratedVersionId('stu_2'),
      needsPhotoVersionCreate: false,
    });

    // 4. Orphan historical request without migrated profile creates version doc once
    const orphanPlan = planGatePassPhotoMigration(
      'GP2026-BBB22222',
      { studentUid: 'stu_orphan', photoUrl: SAMPLE_JPEG },
      knownMap
    );
    expect(orphanPlan.action).toBe('LINK_REQUEST');
    if (orphanPlan.action === 'LINK_REQUEST') {
      expect(orphanPlan.needsPhotoVersionCreate).toBe(true);
      expect(orphanPlan.source?.photoData).toBe(SAMPLE_JPEG);
    }

    expect(parseInlinePhotoDataUrl('/assets/gatepass-reference.jpg')).toBeNull();
  });
});
