import { doc, getDoc, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase';

export const PHOTO_VERSIONS_COL = 'studentPhotoVersions';
export const TARGET_PHOTO_BYTES = 75 * 1024;
export const MAX_PHOTO_BYTES = 95 * 1024;
export const MAX_PHOTO_DATA_URL_LENGTH = 135_000;
export const MAX_PHOTO_DIMENSION = 320;
export const MAX_PHOTO_CACHE_ENTRIES = 60;

const QUALITY_STEPS = [0.82, 0.72, 0.62, 0.52, 0.42];

export interface CapturedPhotoAsset {
  dataUrl: string;
  contentType: 'image/jpeg';
  imageSizeBytes: number;
  width: number;
  height: number;
}

const photoLruCache = new Map<string, string>();
const inFlightPhotoLoads = new Map<string, Promise<string | null>>();

export function isValidJpegDataUrl(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 24 &&
    value.length <= 200_000 &&
    /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(value)
  );
}

export function isLegacyImageDataUrl(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 24 &&
    value.length <= 200_000 &&
    /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(value)
  );
}

export function estimateBase64ByteLength(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - padding);
}

export function createPhotoVersionId(studentUid: string): string {
  const cleanUid = studentUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'stu';
  const randBytes = new Uint8Array(6);
  crypto.getRandomValues(randBytes);
  const randHex = Array.from(randBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `pv_${cleanUid}_${Date.now()}_${randHex}`.slice(0, 120);
}

function setCacheEntry(versionId: string, dataUrl: string): void {
  if (!versionId || !dataUrl) return;
  if (photoLruCache.has(versionId)) {
    photoLruCache.delete(versionId);
  }
  photoLruCache.set(versionId, dataUrl);
  while (photoLruCache.size > MAX_PHOTO_CACHE_ENTRIES) {
    const oldestKey = photoLruCache.keys().next().value;
    if (oldestKey === undefined) break;
    photoLruCache.delete(oldestKey);
  }
}

export function seedPhotoCache(versionId: string, dataUrl: string): void {
  if (!versionId || !isLegacyImageDataUrl(dataUrl)) return;
  setCacheEntry(versionId, dataUrl);
}

export function getCachedPhotoUrl(versionId: string): string | undefined {
  if (!versionId) return undefined;
  const existing = photoLruCache.get(versionId);
  if (!existing) return undefined;
  // Refresh LRU recency
  photoLruCache.delete(versionId);
  photoLruCache.set(versionId, existing);
  return existing;
}

export function clearPhotoCache(): void {
  photoLruCache.clear();
  inFlightPhotoLoads.clear();
}

export function getPhotoCacheSize(): number {
  return photoLruCache.size;
}

function canvasToJpegBlob(
  canvas: HTMLCanvasElement,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob !== 'function') {
      resolve(null);
      return;
    }
    canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not convert compressed photo to data URL.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read compressed photograph.'));
    reader.readAsDataURL(blob);
  });
}

export async function compressCanvasToPhotoAsset(
  sourceCanvas: HTMLCanvasElement,
  targetBytes = TARGET_PHOTO_BYTES,
  hardMaxBytes = MAX_PHOTO_BYTES
): Promise<CapturedPhotoAsset> {
  const dimensionSteps = [1, 0.8];

  for (const scaleFactor of dimensionSteps) {
    let workingCanvas = sourceCanvas;
    if (scaleFactor < 1 && typeof document !== 'undefined') {
      const scaled = document.createElement('canvas');
      scaled.width = Math.max(120, Math.round(sourceCanvas.width * scaleFactor));
      scaled.height = Math.max(120, Math.round(sourceCanvas.height * scaleFactor));
      const sctx = scaled.getContext('2d');
      if (sctx) {
        sctx.drawImage(sourceCanvas, 0, 0, scaled.width, scaled.height);
        workingCanvas = scaled;
      }
    }

    let smallestBlob: Blob | null = null;
    for (const quality of QUALITY_STEPS) {
      const blob = await canvasToJpegBlob(workingCanvas, quality);
      if (!blob) continue;
      if (!smallestBlob || blob.size < smallestBlob.size) {
        smallestBlob = blob;
      }
      if (blob.size <= targetBytes) {
        const dataUrl = await blobToDataUrl(blob);
        if (dataUrl.length <= MAX_PHOTO_DATA_URL_LENGTH) {
          return {
            dataUrl,
            contentType: 'image/jpeg',
            imageSizeBytes: blob.size,
            width: workingCanvas.width,
            height: workingCanvas.height,
          };
        }
      }
    }

    if (smallestBlob && smallestBlob.size <= hardMaxBytes) {
      const dataUrl = await blobToDataUrl(smallestBlob);
      if (dataUrl.length <= MAX_PHOTO_DATA_URL_LENGTH) {
        return {
          dataUrl,
          contentType: 'image/jpeg',
          imageSizeBytes: smallestBlob.size,
          width: workingCanvas.width,
          height: workingCanvas.height,
        };
      }
    }
  }

  throw new Error(
    'Captured photo exceeds size limit after compression. Move to brighter lighting and retake.'
  );
}

export function buildPhotoVersionPayload(
  studentUid: string,
  asset: CapturedPhotoAsset
): { versionId: string; payload: Record<string, unknown> } {
  const versionId = createPhotoVersionId(studentUid);
  return {
    versionId,
    payload: {
      versionId,
      studentUid,
      photoData: asset.dataUrl,
      contentType: 'image/jpeg',
      imageSizeBytes: Math.max(1, Math.round(asset.imageSizeBytes)),
      width: Math.max(1, Math.round(asset.width)),
      height: Math.max(1, Math.round(asset.height)),
      createdAt: serverTimestamp(),
    },
  };
}

export async function getPhotoUrl(params: {
  photoVersionId?: string;
  legacyPhotoUrl?: string;
}): Promise<string | null> {
  const cleanVersionId = (params.photoVersionId || '').trim();
  const cleanLegacy = isLegacyImageDataUrl(params.legacyPhotoUrl)
    ? params.legacyPhotoUrl.trim()
    : '';

  if (cleanVersionId) {
    const cached = getCachedPhotoUrl(cleanVersionId);
    if (cached) return cached;

    const existingFlight = inFlightPhotoLoads.get(cleanVersionId);
    if (existingFlight) {
      return existingFlight;
    }

    const loadPromise = (async (): Promise<string | null> => {
      try {
        const snap = await getDoc(doc(db, PHOTO_VERSIONS_COL, cleanVersionId));
        if (snap.exists()) {
          const dataUrl = snap.data()?.photoData;
          if (isLegacyImageDataUrl(dataUrl)) {
            setCacheEntry(cleanVersionId, dataUrl);
            return dataUrl;
          }
        }
      } catch {
        // Fall through to legacy fallback if available
      }
      return cleanLegacy || null;
    })();

    inFlightPhotoLoads.set(cleanVersionId, loadPromise);
    try {
      return await loadPromise;
    } finally {
      inFlightPhotoLoads.delete(cleanVersionId);
    }
  }

  return cleanLegacy || null;
}
