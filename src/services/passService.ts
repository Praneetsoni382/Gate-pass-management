import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  Timestamp,
  runTransaction,
  serverTimestamp,
  onSnapshot,
  Unsubscribe,
  QueryDocumentSnapshot,
  DocumentData,
  DocumentReference,
} from 'firebase/firestore';
import {
  auth,
  db,
  OperationType,
  handleFirestoreError,
  isBrowserOnline,
  isResourceExhaustedActive,
  isResourceExhaustedError,
  logFirestoreError,
  timestampToMillis,
} from '../firebase';
import { GatePassRequest, UserRole } from '../types';
import { pushService } from './pushService';
import {
  CACHE_TTL_PRESETS,
  cacheInvalidationService,
  firestoreCacheService,
  listenerManager,
  quotaDiagnosticsService,
  requestDeduplicationService,
  stripSensitivePassFields,
  type SerializableQueryCursor,
  type StreamSyncMetadata,
} from './cache';
import {
  getEstimatedServerNow,
  hasSyncedServerClock,
  isServerClockStale,
  recordServerClockSample,
  syncServerTimeOffset,
} from '../utils/serverTime';

const REQUESTS_COL = 'gatePassRequests';
const LOCKS_COL = 'studentRequestLocks';
const PROFILES_COL = 'studentProfiles';
const TG_DIR_COL = 'tgDirectory';
export const PASS_VALIDITY_MS = 30 * 60 * 1000;
export const EXPIRY_SAFETY_BUFFER_MS = 6000;
const inFlightExpireMap = new Map<string, Promise<boolean>>();

function isNetworkOfflineError(error: unknown): boolean {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code || '').trim().toLowerCase()
      : '';
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error || '').toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    /\[code=unavailable\]|\bcode[:=]\s*unavailable\b|\(unavailable\)/.test(msg) ||
    msg.includes('client is offline') ||
    msg.includes('could not reach cloud') ||
    msg.includes("backend didn't respond") ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network error') ||
    msg.includes('network request failed')
  );
}

async function getDocWithRetry(docRef: DocumentReference, retries = 2) {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await getDoc(docRef);
    } catch (err) {
      lastError = err;
      if (
        isResourceExhaustedActive() ||
        isResourceExhaustedError(err) ||
        !isNetworkOfflineError(err) ||
        attempt === retries
      ) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  throw lastError;
}

export function generateUniqueGatePassNo(year = new Date().getFullYear()): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return `GP${year}-${hex}`;
}

export function generateQrNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const QR_PAYLOAD_REGEX = /^GP1\.([A-Za-z0-9_-]{1,128})\.([a-f0-9]{32})$/;

export function buildGatePassQrPayload(requestId: string, qrNonce: string): string {
  return `GP1.${requestId}.${qrNonce}`;
}

export function parseGatePassQrPayload(
  rawText: string
): { valid: true; requestId: string; qrNonce: string } | { valid: false; reason: string } {
  const trimmed = String(rawText || '').trim();
  const match = QR_PAYLOAD_REGEX.exec(trimmed);
  if (!match) {
    return { valid: false, reason: 'Invalid or unrecognized QR code format.' };
  }
  return {
    valid: true,
    requestId: match[1],
    qrNonce: match[2],
  };
}

export function constantTimeHexEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function isPassLogicallyExpired(
  req: Pick<GatePassRequest, 'status' | 'passActivatedAt' | 'expiresAt'>,
  nowMs = getEstimatedServerNow(),
  bufferMs = 0
): boolean {
  if (req.status !== 'APPROVED_ACTIVE') return false;
  const expiresAt =
    typeof req.expiresAt === 'number' && req.expiresAt > 0
      ? req.expiresAt
      : typeof req.passActivatedAt === 'number' && req.passActivatedAt > 0
      ? req.passActivatedAt + PASS_VALIDITY_MS
      : 0;
  if (!expiresAt) return false;
  return nowMs >= expiresAt + bufferMs;
}

export function getRoleExpiryStaggerMs(role: UserRole): number {
  return role === 'STUDENT' ? 2500 : role === 'TG' ? 6500 : 10500;
}

export function getNextExpiryTriggerDelayMs(
  requests: Pick<GatePassRequest, 'status' | 'passActivatedAt' | 'expiresAt'>[],
  role: UserRole,
  nowMs = getEstimatedServerNow(),
  jitterMs = 0
): number | null {
  let earliestTargetAt: number | null = null;
  const stagger = getRoleExpiryStaggerMs(role) + Math.max(0, jitterMs);

  for (const req of requests) {
    if (req.status !== 'APPROVED_ACTIVE') continue;
    const expiresAt =
      typeof req.expiresAt === 'number' && req.expiresAt > 0
        ? req.expiresAt
        : typeof req.passActivatedAt === 'number' && req.passActivatedAt > 0
        ? req.passActivatedAt + PASS_VALIDITY_MS
        : 0;
    if (!expiresAt) continue;
    const triggerAt = expiresAt + stagger;
    if (earliestTargetAt === null || triggerAt < earliestTargetAt) {
      earliestTargetAt = triggerAt;
    }
  }

  if (earliestTargetAt === null) return null;
  return Math.max(0, earliestTargetAt - nowMs);
}

function dispatchNotificationReliably(
  requestId: string,
  eventType: 'GATE_PASS_CREATED' | 'TG_APPROVED' | 'HOD_APPROVED'
): void {
  void (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await pushService.dispatchGatePassEventNotification(requestId, eventType);
        if (res.ok) return;
      } catch {
        // Retry once on transient failures
      }
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 800));
      }
    }
  })();
}

function mapRequestDoc(data: Record<string, unknown>, id: string): GatePassRequest {
  const passActivatedAt = data.passActivatedAt
    ? timestampToMillis(data.passActivatedAt)
    : undefined;
  const expiresAt = passActivatedAt ? passActivatedAt + PASS_VALIDITY_MS : undefined;

  return {
    id: (data.id as string) || id,
    gatePassNo: data.gatePassNo as string,
    studentUid: data.studentUid as string,
    studentName: data.studentName as string,
    studentLoginId: data.studentLoginId as string,
    branch: data.branch as string,
    academicBatch: data.academicBatch as string,
    parentContact: data.parentContact as string,
    photoVersionId: typeof data.photoVersionId === 'string' ? data.photoVersionId : undefined,
    photoUrl: typeof data.photoUrl === 'string' ? data.photoUrl : undefined,
    reason: data.reason as string,
    status: data.status as GatePassRequest['status'],
    createdAt: timestampToMillis(data.createdAt),
    updatedAt: timestampToMillis(data.updatedAt),
    tgUid: data.tgUid as string,
    tgName: data.tgName as string,
    tgDecision: data.tgDecision as GatePassRequest['tgDecision'],
    tgDecidedAt: data.tgDecidedAt ? timestampToMillis(data.tgDecidedAt) : undefined,
    tgRejectionReason: data.tgRejectionReason as string | undefined,
    hodUid: data.hodUid as string | undefined,
    hodName: data.hodName as string | undefined,
    hodDecision: data.hodDecision as GatePassRequest['hodDecision'],
    hodDecidedAt: data.hodDecidedAt ? timestampToMillis(data.hodDecidedAt) : undefined,
    hodRejectionReason: data.hodRejectionReason as string | undefined,
    passActivatedAt,
    expiresAt,
    qrNonce: typeof data.qrNonce === 'string' ? data.qrNonce : undefined,
    hodOverride: typeof data.hodOverride === 'boolean' ? data.hodOverride : undefined,
  };
}

class RequestRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RequestRejectedError';
  }
}

export interface CachedHistoryState {
  requests: GatePassRequest[];
  serializedCursor: SerializableQueryCursor | null;
  hasMore: boolean;
}

function isLiveQuerySnapshot(
  cursor: QueryDocumentSnapshot<DocumentData> | SerializableQueryCursor | null | undefined
): cursor is QueryDocumentSnapshot<DocumentData> {
  return Boolean(
    cursor &&
      typeof cursor === 'object' &&
      'data' in cursor &&
      typeof (cursor as QueryDocumentSnapshot<DocumentData>).data === 'function'
  );
}

export const passService = {
  async getCachedHistoryState(
    role: UserRole,
    uid: string
  ): Promise<CachedHistoryState | null> {
    const v2 = await firestoreCacheService.readWarmOnly<CachedHistoryState>(
      'historyPages',
      `historyPage:${role}:${uid}:extra:v2`
    );
    if (v2 && Array.isArray(v2.requests)) {
      return {
        requests: v2.requests,
        serializedCursor: v2.serializedCursor ?? null,
        hasMore: typeof v2.hasMore === 'boolean' ? v2.hasMore : true,
      };
    }

    const legacy = await firestoreCacheService.readWarmOnly<GatePassRequest[]>(
      'historyPages',
      `historyPage:${role}:${uid}:extra`
    );
    if (Array.isArray(legacy) && legacy.length > 0) {
      return {
        requests: legacy,
        serializedCursor: null,
        hasMore: true,
      };
    }
    return null;
  },

  async persistHistoryState(
    role: UserRole,
    uid: string,
    state: CachedHistoryState
  ): Promise<void> {
    if (!uid) return;
    const bounded = state.requests.slice(0, 150).map(stripSensitivePassFields);
    await firestoreCacheService.warmCache({
      key: `historyPage:${role}:${uid}:extra:v2`,
      namespace: 'requests',
      store: 'historyPages',
      uidScope: uid,
      ttlMs: CACHE_TTL_PRESETS.historyPage.ttlMs,
      swrMs: CACHE_TTL_PRESETS.historyPage.swrMs,
      value: {
        requests: bounded,
        serializedCursor: state.serializedCursor ?? null,
        hasMore: Boolean(state.hasMore),
      },
    });
  },

  async getCachedHistoryRequests(
    role: UserRole,
    uid: string
  ): Promise<GatePassRequest[]> {
    const state = await this.getCachedHistoryState(role, uid);
    return state ? state.requests : [];
  },

  async persistHistoryRequests(
    role: UserRole,
    uid: string,
    requests: GatePassRequest[]
  ): Promise<void> {
    if (!uid || requests.length === 0) return;
    const bounded = requests.slice(0, 150).map(stripSensitivePassFields);
    await firestoreCacheService.warmCache({
      key: `historyPage:${role}:${uid}:extra`,
      namespace: 'requests',
      store: 'historyPages',
      uidScope: uid,
      ttlMs: CACHE_TTL_PRESETS.historyPage.ttlMs,
      swrMs: CACHE_TTL_PRESETS.historyPage.swrMs,
      value: bounded,
    });
  },

  subscribeRequests(
    uid: string,
    role: UserRole,
    callback: (requests: GatePassRequest[]) => void,
    onSyncMeta?: (meta: StreamSyncMetadata) => void,
    options?: { onPendingCapWarning?: (warning: string | null) => void }
  ): Unsubscribe {
    const streamKey = `requests:${role}:${uid}`;
    const cacheKey = `requests:${role}:${uid}:live`;

    // Warm-hydrate synchronously/asynchronously from sanitized IndexedDB cache
    let receivedLiveOrCached = false;
    void firestoreCacheService
      .readWarmOnly<GatePassRequest[]>('historyPages', cacheKey)
      .then((warmList) => {
        if (!receivedLiveOrCached && Array.isArray(warmList) && warmList.length > 0) {
          callback(warmList);
        }
      })
      .catch(() => {});

    return listenerManager.subscribe<GatePassRequest[]>(
      streamKey,
      (emit, emitError) => {
        const colRef = collection(db, REQUESTS_COL);

        if (role === 'HOD') {
          const pendingMap = new Map<string, GatePassRequest>();
          const approvedActiveMap = new Map<string, GatePassRequest>();
          const recentMap = new Map<string, GatePassRequest>();
          let pendingFromCache = false;
          let approvedFromCache = false;
          let recentFromCache = false;
          let pendingWrites = false;
          let approvedWrites = false;
          let recentPendingWrites = false;

          const emitMerged = () => {
            const merged = new Map<string, GatePassRequest>(recentMap);
            for (const [k, v] of approvedActiveMap.entries()) {
              merged.set(k, v);
            }
            for (const [k, v] of pendingMap.entries()) {
              merged.set(k, v);
            }
            const list = Array.from(merged.values());
            list.sort((a, b) => b.createdAt - a.createdAt);
            receivedLiveOrCached = true;
            const fromCache = pendingFromCache || approvedFromCache || recentFromCache;
            const signature = `${list.length}:${list
              .map((r) => `${r.id}@${r.updatedAt || 0}@${r.status}`)
              .join('|')}`;
            firestoreCacheService.scheduleWarmCache({
              key: cacheKey,
              namespace: 'requests',
              store: 'historyPages',
              uidScope: uid,
              ttlMs: CACHE_TTL_PRESETS.historyPage.ttlMs,
              swrMs: CACHE_TTL_PRESETS.historyPage.swrMs,
              value: list.map(stripSensitivePassFields),
              signature,
              fromCache,
            });
            emit(list, {
              fromCache,
              hasPendingWrites: pendingWrites || approvedWrites || recentPendingWrites,
            });
          };

          const activeWindowStart = Timestamp.fromMillis(
            getEstimatedServerNow() - 3 * 60 * 60 * 1000
          );
          const pendingQ = query(
            colRef,
            where('status', 'in', ['PENDING_TG', 'PENDING_HOD']),
            limit(200)
          );
          const approvedActiveQ = query(
            colRef,
            where('status', '==', 'APPROVED_ACTIVE'),
            where('passActivatedAt', '>=', activeWindowStart),
            limit(100)
          );
          const recentQ = query(colRef, orderBy('createdAt', 'desc'), limit(25));

          const unsubPending = onSnapshot(
            pendingQ,
            (snapshot) => {
              pendingFromCache = Boolean(snapshot.metadata?.fromCache);
              pendingWrites = Boolean(snapshot.metadata?.hasPendingWrites);
              pendingMap.clear();
              snapshot.docs.forEach((d) => {
                pendingMap.set(d.id, mapRequestDoc(d.data(), d.id));
              });
              if (snapshot.docs.length === 200) {
                options?.onPendingCapWarning?.('Showing the 200 oldest pending requests');
              } else {
                options?.onPendingCapWarning?.(null);
              }
              emitMerged();
            },
            (error) => {
              logFirestoreError(error, OperationType.LIST, REQUESTS_COL);
              emitError(error);
            }
          );

          const unsubApprovedActive = onSnapshot(
            approvedActiveQ,
            (snapshot) => {
              approvedFromCache = Boolean(snapshot.metadata?.fromCache);
              approvedWrites = Boolean(snapshot.metadata?.hasPendingWrites);
              approvedActiveMap.clear();
              snapshot.docs.forEach((d) => {
                approvedActiveMap.set(d.id, mapRequestDoc(d.data(), d.id));
              });
              emitMerged();
            },
            (error) => {
              logFirestoreError(error, OperationType.LIST, REQUESTS_COL);
              emitError(error);
            }
          );

          const unsubRecent = onSnapshot(
            recentQ,
            (snapshot) => {
              recentFromCache = Boolean(snapshot.metadata?.fromCache);
              recentPendingWrites = Boolean(snapshot.metadata?.hasPendingWrites);
              recentMap.clear();
              snapshot.docs.forEach((d) => {
                recentMap.set(d.id, mapRequestDoc(d.data(), d.id));
              });
              emitMerged();
            },
            (error) => {
              logFirestoreError(error, OperationType.LIST, REQUESTS_COL);
              emitError(error);
            }
          );

          return () => {
            firestoreCacheService.cancelScheduledWarmCache(cacheKey);
            unsubPending();
            unsubApprovedActive();
            unsubRecent();
          };
        }

        const q =
          role === 'TG'
            ? query(colRef, where('tgUid', '==', uid), orderBy('createdAt', 'desc'), limit(30))
            : query(colRef, where('studentUid', '==', uid), orderBy('createdAt', 'desc'), limit(10));

        const unsubSnap = onSnapshot(
          q,
          (snapshot) => {
            const list = snapshot.docs.map((d) => mapRequestDoc(d.data(), d.id));
            list.sort((a, b) => b.createdAt - a.createdAt);
            receivedLiveOrCached = true;
            const fromCache = Boolean(snapshot.metadata?.fromCache);
            const signature = `${list.length}:${list
              .map((r) => `${r.id}@${r.updatedAt || 0}@${r.status}`)
              .join('|')}`;
            firestoreCacheService.scheduleWarmCache({
              key: cacheKey,
              namespace: 'requests',
              store: 'historyPages',
              uidScope: uid,
              ttlMs: CACHE_TTL_PRESETS.historyPage.ttlMs,
              swrMs: CACHE_TTL_PRESETS.historyPage.swrMs,
              value: list.map(stripSensitivePassFields),
              signature,
              fromCache,
            });
            emit(list, {
              fromCache,
              hasPendingWrites: Boolean(snapshot.metadata?.hasPendingWrites),
            });
          },
          (error) => {
            logFirestoreError(error, OperationType.LIST, REQUESTS_COL);
            emitError(error);
          }
        );

        return () => {
          firestoreCacheService.cancelScheduledWarmCache(cacheKey);
          unsubSnap();
        };
      },
      (list) => {
        receivedLiveOrCached = true;
        callback(list);
      },
      { onSyncMeta }
    );
  },

  async fetchHistoryPage(params: {
    role: UserRole;
    uid: string;
    pageSize?: number;
    cursor?: QueryDocumentSnapshot<DocumentData> | SerializableQueryCursor | null;
  }): Promise<{
    requests: GatePassRequest[];
    nextCursor: QueryDocumentSnapshot<DocumentData> | null;
    serializedCursor: SerializableQueryCursor | null;
    hasMore: boolean;
  }> {
    const pageSize = Math.min(Math.max(params.pageSize || 25, 10), 100);
    const dedupeKey = `historyPage:${params.role}:${params.uid}:${params.cursor?.id || 'START'}:${pageSize}`;

    return requestDeduplicationService.runDeduplicated(dedupeKey, async () => {
      const colRef = collection(db, REQUESTS_COL);
      const baseConstraints =
        params.role === 'HOD'
          ? [orderBy('createdAt', 'desc')]
          : params.role === 'TG'
          ? [where('tgUid', '==', params.uid), orderBy('createdAt', 'desc')]
          : [where('studentUid', '==', params.uid), orderBy('createdAt', 'desc')];

      try {
        let cursorConstraint: ReturnType<typeof startAfter> | null = null;
        if (params.cursor) {
          if (isLiveQuerySnapshot(params.cursor)) {
            cursorConstraint = startAfter(params.cursor);
          } else {
            quotaDiagnosticsService.recordDirectRead(`historyPage:cursor:${params.role}`, 1);
            const cursorSnap = await getDoc(doc(db, REQUESTS_COL, params.cursor.id));
            if (cursorSnap.exists()) {
              cursorConstraint = startAfter(cursorSnap);
            } else if (typeof params.cursor.orderValueMs === 'number') {
              cursorConstraint = startAfter(Timestamp.fromMillis(params.cursor.orderValueMs));
            }
          }
        }

        const q = cursorConstraint
          ? query(colRef, ...baseConstraints, cursorConstraint, limit(pageSize))
          : query(colRef, ...baseConstraints, limit(pageSize));

        quotaDiagnosticsService.recordDirectRead(`historyPage:${params.role}`);
        const snap = await getDocs(q);
        const requests = snap.docs.map((d) => mapRequestDoc(d.data(), d.id));
        const nextCursor = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
        const serializedCursor: SerializableQueryCursor | null = nextCursor
          ? {
              id: nextCursor.id,
              orderField: 'createdAt',
              orderValueMs: timestampToMillis(nextCursor.data()?.createdAt),
            }
          : null;
        return {
          requests,
          nextCursor,
          serializedCursor,
          hasMore: snap.docs.length === pageSize,
        };
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, REQUESTS_COL);
      }
    });
  },

  async createRequest(data: {
    studentUid: string;
    studentName: string;
    studentLoginId: string;
    branch: string;
    academicBatch: string;
    parentContact: string;
    photoVersionId?: string;
    photoUrl?: string;
    reason: string;
    tgUid: string;
    tgName: string;
  }): Promise<{ success: boolean; request?: GatePassRequest; error?: string }> {
    const cleanReason = data.reason.trim().slice(0, 250);
    if (cleanReason.length < 5) {
      return {
        success: false,
        error: 'Please provide a specific reason for leaving (at least 5 characters).',
      };
    }

    const lockRef = doc(db, LOCKS_COL, data.studentUid);
    let initialLockSnap;
    try {
      initialLockSnap = await getDocWithRetry(lockRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, `${LOCKS_COL}/${data.studentUid}`);
    }

    let attemptedAutoExpire = false;

    if (initialLockSnap.exists()) {
      await syncServerTimeOffset(true);

      const lock = initialLockSnap.data();
      let lockStatus = String(lock.status || '');
      const activeRequestId =
        typeof lock.activeRequestId === 'string' ? lock.activeRequestId.trim() : '';
      let activatedMs = lock.passActivatedAt ? timestampToMillis(lock.passActivatedAt) : 0;

      if (activeRequestId && (!activatedMs || lockStatus !== 'APPROVED_ACTIVE')) {
        try {
          const activeReqSnap = await getDoc(doc(db, REQUESTS_COL, activeRequestId));
          if (activeReqSnap.exists()) {
            const reqData = activeReqSnap.data();
            if (typeof reqData?.status === 'string') {
              lockStatus = reqData.status;
            }
            if (!activatedMs && reqData?.passActivatedAt) {
              activatedMs = timestampToMillis(reqData.passActivatedAt);
            }
          }
        } catch {
          // Proceed
        }
      }

      if (lockStatus === 'EXPIRED' && activeRequestId) {
        attemptedAutoExpire = true;
        try {
          await this.expirePass(
            activeRequestId,
            data.studentUid,
            data.studentUid,
            'STUDENT',
            data.studentName,
            { safetyBufferMs: 1000 }
          );
        } catch (err) {
          if (isNetworkOfflineError(err)) {
            return {
              success: false,
              error: 'Unable to reach the server right now. Check your internet connection and try again.',
            };
          }
        }
      } else if (lockStatus === 'APPROVED_ACTIVE' && activatedMs > 0) {
        const expiresAtMs = activatedMs + PASS_VALIDITY_MS;
        const estimatedNow = getEstimatedServerNow();

        if (estimatedNow < expiresAtMs) {
          return {
            success: false,
            error:
              'You already have an unresolved request or an active gate pass. You cannot submit another request until it is resolved or expired.',
          };
        }

        // If the student clicked Submit immediately at 30:00.000–30:01.500, wait out
        // the brief server clock-skew margin so Firestore `request.time >= passActivatedAt + 30m` succeeds.
        const remainingSafetyMs = expiresAtMs + 1500 - estimatedNow;
        if (remainingSafetyMs > 0 && remainingSafetyMs <= 1500) {
          await new Promise((r) => setTimeout(r, remainingSafetyMs));
        }

        attemptedAutoExpire = true;
        try {
          await this.expirePass(
            activeRequestId,
            data.studentUid,
            data.studentUid,
            'STUDENT',
            data.studentName,
            { safetyBufferMs: 1000 }
          );
        } catch (err) {
          if (isNetworkOfflineError(err)) {
            return {
              success: false,
              error: 'Unable to reach the server right now. Check your internet connection and try again.',
            };
          }
        }
      } else {
        return {
          success: false,
          error:
            'You already have an unresolved request or an active gate pass. You cannot submit another request until it is resolved or expired.',
        };
      }
    }

    let createdPassNo = '';
    let transactionStage = 'starting request transaction';
    let createdRequestPayload: GatePassRequest | undefined;

    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await runTransaction(db, async (tx) => {
            transactionStage = 'reading student profile and request lock';
        const profileRef = doc(db, PROFILES_COL, data.studentUid);
        const [lockSnap, profileSnap] = await Promise.all([
          tx.get(lockRef),
          tx.get(profileRef),
        ]);

        if (!profileSnap.exists()) {
          throw new RequestRejectedError(
            'Your student profile must be completed before submitting a gate pass request.'
          );
        }

        const stuProfile = profileSnap.data() as Record<string, unknown>;
        const assignedTgUid = String(stuProfile.assignedTgUid || '').trim();
        if (!assignedTgUid) {
          throw new RequestRejectedError('No assigned Teacher Guardian found on your profile.');
        }

        transactionStage = 'reading assigned Teacher Guardian directory entry';
        const tgDirRef = doc(db, TG_DIR_COL, assignedTgUid);
        const tgDirSnap = await tx.get(tgDirRef);
        if (!tgDirSnap.exists() || tgDirSnap.data()?.active !== true) {
          throw new RequestRejectedError(
            'Your assigned Teacher Guardian is currently unavailable. Contact HOD.'
          );
        }

        if (lockSnap.exists()) {
          throw new RequestRejectedError(
            attemptedAutoExpire
              ? 'Your previous gate pass is finishing expiration on the server. Please tap Submit again in 2 seconds.'
              : 'You already have an unresolved request or an active gate pass. You cannot submit another request until it is resolved or expired.'
          );
        }

        transactionStage = 'checking generated gate pass document ID';
        const year = new Date(getEstimatedServerNow()).getFullYear();
        let candidateNo = generateUniqueGatePassNo(year);
        let reqRef = doc(db, REQUESTS_COL, candidateNo);
        for (let attempt = 0; attempt < 3; attempt++) {
          const existingReqSnap = await tx.get(reqRef);
          if (!existingReqSnap.exists()) break;
          candidateNo = generateUniqueGatePassNo(year);
          reqRef = doc(db, REQUESTS_COL, candidateNo);
        }

        const tgDirData = tgDirSnap.data() as Record<string, unknown>;
        const authoritativeStudentName = String(stuProfile.fullName || '').slice(0, 100);
        const authoritativeTgName = String(tgDirData.fullName || stuProfile.assignedTgName || '').slice(0, 100);
        const candidatePhotoVersionId =
          typeof stuProfile.photoVersionId === 'string'
            ? stuProfile.photoVersionId.trim()
            : '';
        // Keep the client-side fallback contract identical to firestore.rules:
        // only a non-empty, valid Firestore document ID is a usable photo version.
        const authoritativePhotoVersionId =
          candidatePhotoVersionId && /^[a-zA-Z0-9_-]{1,128}$/.test(candidatePhotoVersionId)
            ? candidatePhotoVersionId
            : '';
        const legacyPhotoUrl = String(stuProfile.photoUrl || '');

        const reqPayload: Record<string, unknown> = {
          id: candidateNo,
          gatePassNo: candidateNo,
          studentUid: data.studentUid,
          studentName: authoritativeStudentName,
          studentLoginId: String(stuProfile.loginId || '').slice(0, 128),
          branch: String(stuProfile.branch || '').slice(0, 100),
          academicBatch: String(stuProfile.batchName || '').slice(0, 60),
          parentContact: String(stuProfile.parentContact || '').slice(0, 15),
          ...(authoritativePhotoVersionId
            ? { photoVersionId: authoritativePhotoVersionId }
            : { photoUrl: legacyPhotoUrl }),
          reason: cleanReason,
          status: 'PENDING_TG' as const,
          tgUid: assignedTgUid,
          tgName: authoritativeTgName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        // Firestore evaluates the security rules for all writes at commit.
        // Keep the stage and all document paths in the error context because a
        // permission-denied response does not identify which write was rejected.
        transactionStage = 'committing gate pass request and student lock';
        tx.set(reqRef, reqPayload);
        tx.set(lockRef, {
          studentUid: data.studentUid,
          activeRequestId: candidateNo,
          status: 'PENDING_TG',
          tgUid: assignedTgUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        createdPassNo = candidateNo;
        createdRequestPayload = {
          ...(reqPayload as Omit<GatePassRequest, 'createdAt' | 'updatedAt'>),
          createdAt: getEstimatedServerNow(),
          updatedAt: getEstimatedServerNow(),
        };
          });
          break;
        } catch (txError) {
          if (
            txError instanceof RequestRejectedError ||
            isResourceExhaustedActive() ||
            isResourceExhaustedError(txError) ||
            !isNetworkOfflineError(txError) ||
            attempt === 1
          ) {
            throw txError;
          }
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    } catch (error) {
      if (error instanceof RequestRejectedError) {
        return { success: false, error: error.message };
      }
      const transactionPaths = [
        `${REQUESTS_COL}/${createdPassNo || 'generated-during-transaction'}`,
        `${LOCKS_COL}/${data.studentUid}`,
      ].join(', ');
      console.error('[GatePass Request] Atomic transaction failed.', {
        stage: transactionStage,
        affectedPaths: transactionPaths,
        firebaseCode:
          error && typeof error === 'object' && 'code' in error
            ? String((error as { code?: unknown }).code || '')
            : undefined,
        // Keep the original SDK error so its stack/code remain inspectable.
        originalError: error,
      });
      handleFirestoreError(
        error,
        OperationType.CREATE,
        `atomic transaction [stage=${transactionStage}; writes=${transactionPaths}]`
      );
    }

    if (createdPassNo) {
      quotaDiagnosticsService.recordWriteInitiated('createRequest', 2);
      void cacheInvalidationService.invalidate('requests', {
        uid: data.studentUid,
        entityId: createdPassNo,
      });
      dispatchNotificationReliably(createdPassNo, 'GATE_PASS_CREATED');
    }

    return {
      success: true,
      request: createdRequestPayload,
    };
  },

  async tgApprove(
    requestId: string,
    studentUid: string,
    tgUid: string,
    _tgName: string,
    _studentName: string
  ): Promise<void> {
    const reqRef = doc(db, REQUESTS_COL, requestId);
    const lockRef = doc(db, LOCKS_COL, studentUid);

    try {
      await runTransaction(db, async (tx) => {
        const [reqSnap, lockSnap] = await Promise.all([tx.get(reqRef), tx.get(lockRef)]);

        if (!reqSnap.exists() || reqSnap.data()?.status !== 'PENDING_TG') {
          throw new RequestRejectedError('This gate pass request is no longer pending TG review.');
        }

        if (reqSnap.data()?.tgUid !== tgUid) {
          throw new RequestRejectedError('You are not the assigned TG for this request.');
        }

        const now = serverTimestamp();
        tx.update(reqRef, {
          status: 'PENDING_HOD',
          tgDecision: 'APPROVED',
          tgDecidedAt: now,
          updatedAt: now,
        });

        if (lockSnap.exists() && lockSnap.data()?.activeRequestId === requestId) {
          tx.update(lockRef, {
            status: 'PENDING_HOD',
            updatedAt: now,
          });
        }
      });
    } catch (error) {
      if (error instanceof RequestRejectedError) {
        throw error;
      }
      handleFirestoreError(error, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
    }

    quotaDiagnosticsService.recordWriteInitiated('tgApprove', 2);
    void cacheInvalidationService.invalidate('requests', {
      uid: studentUid,
      entityId: requestId,
    });
    dispatchNotificationReliably(requestId, 'TG_APPROVED');
  },

  async hodApprove(
    requestId: string,
    studentUid: string,
    hodUid: string,
    hodName: string,
    _studentName: string
  ): Promise<void> {
    const reqRef = doc(db, REQUESTS_COL, requestId);
    const lockRef = doc(db, LOCKS_COL, studentUid);

    try {
      await runTransaction(db, async (tx) => {
        const [reqSnap, lockSnap] = await Promise.all([tx.get(reqRef), tx.get(lockRef)]);

        if (!reqSnap.exists() || reqSnap.data()?.status !== 'PENDING_HOD') {
          throw new RequestRejectedError('This gate pass request is no longer awaiting HOD approval.');
        }

        const cleanHodName = (hodName || '').trim().slice(0, 100) || 'Dr. Vivek Sharma (HOD)';
        const qrNonce = generateQrNonce();
        const now = serverTimestamp();
        tx.update(reqRef, {
          status: 'APPROVED_ACTIVE',
          hodUid,
          hodName: cleanHodName,
          hodDecision: 'APPROVED',
          hodDecidedAt: now,
          passActivatedAt: now,
          qrNonce,
          updatedAt: now,
        });

        if (lockSnap.exists() && lockSnap.data()?.activeRequestId === requestId) {
          tx.update(lockRef, {
            status: 'APPROVED_ACTIVE',
            passActivatedAt: now,
            updatedAt: now,
          });
        }
      });

      const refreshed = await getDoc(reqRef).catch(() => null);
      if (refreshed?.exists()) {
        const activatedMs = timestampToMillis(refreshed.data()?.passActivatedAt);
        if (activatedMs > 0) {
          recordServerClockSample(activatedMs);
        }
      }
    } catch (error) {
      if (error instanceof RequestRejectedError) {
        throw error;
      }
      handleFirestoreError(error, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
    }

    quotaDiagnosticsService.recordWriteInitiated('hodApprove', 2);
    void cacheInvalidationService.invalidate('requests', {
      uid: studentUid,
      entityId: requestId,
    });
    dispatchNotificationReliably(requestId, 'HOD_APPROVED');
  },

  async hodOverrideActivate(
    requestId: string,
    studentUid: string,
    hodUid: string,
    hodName: string
  ): Promise<void> {
    const reqRef = doc(db, REQUESTS_COL, requestId);
    const lockRef = doc(db, LOCKS_COL, studentUid);

    try {
      await runTransaction(db, async (tx) => {
        const [reqSnap, lockSnap] = await Promise.all([tx.get(reqRef), tx.get(lockRef)]);

        if (!reqSnap.exists() || reqSnap.data()?.status !== 'PENDING_TG') {
          throw new RequestRejectedError('This request is no longer waiting for TG review.');
        }

        const cleanHodName = (hodName || '').trim().slice(0, 100) || 'Dr. Vivek Sharma (HOD)';
        const qrNonce = generateQrNonce();
        const now = serverTimestamp();
        tx.update(reqRef, {
          status: 'APPROVED_ACTIVE',
          hodUid,
          hodName: cleanHodName,
          hodDecision: 'APPROVED',
          hodDecidedAt: now,
          passActivatedAt: now,
          qrNonce,
          hodOverride: true,
          updatedAt: now,
        });

        if (lockSnap.exists() && lockSnap.data()?.activeRequestId === requestId) {
          tx.update(lockRef, {
            status: 'APPROVED_ACTIVE',
            passActivatedAt: now,
            updatedAt: now,
          });
        }
      });

      const refreshed = await getDoc(reqRef).catch(() => null);
      if (refreshed?.exists()) {
        const activatedMs = timestampToMillis(refreshed.data()?.passActivatedAt);
        if (activatedMs > 0) {
          recordServerClockSample(activatedMs);
        }
      }
    } catch (error) {
      if (error instanceof RequestRejectedError) {
        throw error;
      }
      handleFirestoreError(error, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
    }

    quotaDiagnosticsService.recordWriteInitiated('hodOverrideActivate', 2);
    void cacheInvalidationService.invalidate('requests', {
      uid: studentUid,
      entityId: requestId,
    });
    dispatchNotificationReliably(requestId, 'HOD_APPROVED');
  },

  async tgReject(requestId: string, studentUid?: string): Promise<void> {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new RequestRejectedError('Please sign in again to reject this request.');
    }

    let idToken = '';
    try {
      idToken = await currentUser.getIdToken();
    } catch {
      throw new RequestRejectedError('Unable to verify your session. Please sign in again.');
    }

    let shouldFallbackToClientTx = false;
    let resolvedStudentUid = (studentUid || '').trim();

    try {
      const response = await fetch('/api/requests/tg-reject', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ requestId }),
      });

      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        code?: string;
        error?: string;
        message?: string;
      } | null;
      const isJsonObject = Boolean(payload && typeof payload === 'object');

      if (response.ok && payload?.ok === true) {
        void cacheInvalidationService.invalidate('requests', {
          uid: resolvedStudentUid || currentUser.uid,
          entityId: requestId,
        });
        return;
      }

      const fallbackServerCodes = new Set([
        'MISSING_ADMIN_CREDENTIALS',
        'ADMIN_INIT_FAILED',
        'FIRESTORE_PERMISSION_DENIED',
      ]);

      const isUnreachableHtmlOrGateway =
        !isJsonObject ||
        (response.status === 404 && !payload?.code) ||
        response.status === 405 ||
        response.status === 502 ||
        response.status === 504 ||
        (response.status === 503 &&
          (!payload?.code || fallbackServerCodes.has(payload.code)));

      if (isUnreachableHtmlOrGateway) {
        shouldFallbackToClientTx = true;
      } else {
        throw new RequestRejectedError(
          payload?.error || payload?.message || 'Failed to reject gate pass request.'
        );
      }
    } catch (err) {
      if (err instanceof RequestRejectedError) {
        throw err;
      }
      shouldFallbackToClientTx = true;
    }

    if (!shouldFallbackToClientTx) {
      return;
    }

    // Fallback: atomic client-side Firestore purge (enforced by firestore.rules when /api is unreachable on mobile/static hosts)
    const reqRef = doc(db, REQUESTS_COL, requestId);
    try {
      await runTransaction(db, async (tx) => {
        const reqSnap = await tx.get(reqRef);
        if (!reqSnap.exists()) {
          throw new RequestRejectedError('Gate pass request not found.');
        }

        const reqData = reqSnap.data();
        if (String(reqData?.tgUid || '') !== currentUser.uid) {
          throw new RequestRejectedError('You are not the assigned Teacher Guardian for this request.');
        }
        if (reqData?.status !== 'PENDING_TG') {
          throw new RequestRejectedError('This request is no longer pending TG review.');
        }

        const lockStudentUid = resolvedStudentUid || String(reqData?.studentUid || '').trim();
        resolvedStudentUid = lockStudentUid;
        const lockRef = lockStudentUid ? doc(db, LOCKS_COL, lockStudentUid) : null;
        const lockSnap = lockRef ? await tx.get(lockRef) : null;

        tx.delete(reqRef);
        if (
          lockRef &&
          lockSnap &&
          lockSnap.exists() &&
          String(lockSnap.data()?.activeRequestId || '') === requestId
        ) {
          tx.delete(lockRef);
        }
      });
    } catch (error) {
      if (error instanceof RequestRejectedError) {
        throw error;
      }
      handleFirestoreError(error, OperationType.DELETE, `${REQUESTS_COL}/${requestId}`);
    }

    quotaDiagnosticsService.recordWriteInitiated('tgReject', 2);
    void cacheInvalidationService.invalidate('requests', {
      uid: resolvedStudentUid || currentUser.uid,
      entityId: requestId,
    });
  },

  async expirePass(
    requestId: string,
    studentUid: string,
    _actorUid: string,
    _actorRole: UserRole,
    _actorName: string,
    options?: { safetyBufferMs?: number }
  ): Promise<boolean> {
    const existingInFlight = inFlightExpireMap.get(requestId);
    if (existingInFlight) {
      return existingInFlight;
    }

    const expirePromise = (async () => {
      if (isResourceExhaustedActive()) {
        return false;
      }
      if (!hasSyncedServerClock() || isServerClockStale(60_000)) {
        await syncServerTimeOffset(isServerClockStale(60_000));
      }

      const effectiveBufferMs =
        typeof options?.safetyBufferMs === 'number'
          ? Math.max(0, options.safetyBufferMs)
          : EXPIRY_SAFETY_BUFFER_MS;
      const reqRef = doc(db, REQUESTS_COL, requestId);
      const lockRef = doc(db, LOCKS_COL, studentUid);

      const runExpireTx = async (): Promise<boolean> => {
        let txTransitioned = false;
        await runTransaction(db, async (tx) => {
          const [reqSnap, lockSnap] = await Promise.all([tx.get(reqRef), tx.get(lockRef)]);

          if (reqSnap.exists() && reqSnap.data()?.status === 'EXPIRED') {
            // Reclaim orphaned lock if request is already EXPIRED on the backend
            if (lockSnap.exists() && lockSnap.data()?.activeRequestId === requestId) {
              tx.delete(lockRef);
              txTransitioned = true;
            }
            return;
          }

          if (!reqSnap.exists() || reqSnap.data()?.status !== 'APPROVED_ACTIVE') {
            return;
          }

          const activatedTs = reqSnap.data()?.passActivatedAt;
          if (!activatedTs) {
            return;
          }

          const activatedMs = timestampToMillis(activatedTs);
          if (getEstimatedServerNow() < activatedMs + PASS_VALIDITY_MS + effectiveBufferMs) {
            return;
          }

          tx.update(reqRef, {
            status: 'EXPIRED',
            updatedAt: serverTimestamp(),
          });

          if (lockSnap.exists() && lockSnap.data()?.activeRequestId === requestId) {
            tx.delete(lockRef);
          }

          txTransitioned = true;
        });
        return txTransitioned;
      };

      try {
        return await runExpireTx();
      } catch (error) {
        const errCode =
          error && typeof error === 'object' && 'code' in error
            ? String((error as { code?: unknown }).code)
            : '';
        if (errCode === 'permission-denied' && !isResourceExhaustedActive() && !isResourceExhaustedError(error)) {
          await syncServerTimeOffset(true);
          await new Promise((r) => setTimeout(r, 1200));
          try {
            return await runExpireTx();
          } catch (retryErr) {
            logFirestoreError(retryErr, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
            return false;
          }
        }
        logFirestoreError(error, OperationType.UPDATE, `${REQUESTS_COL}/${requestId}`);
        return false;
      }
    })();

    inFlightExpireMap.set(requestId, expirePromise);
    try {
      return await expirePromise;
    } finally {
      inFlightExpireMap.delete(requestId);
    }
  },

  async reconcileExpiredPasses(params: {
    requests: GatePassRequest[];
    actorUid: string;
    actorRole: UserRole;
    actorName: string;
    staggerMs?: number;
    maxBatch?: number;
  }): Promise<{ expiredIds: string[]; failedIds: string[] }> {
    if (isResourceExhaustedActive()) {
      return { expiredIds: [], failedIds: [] };
    }
    if (!hasSyncedServerClock() || isServerClockStale(60_000)) {
      await syncServerTimeOffset(isServerClockStale(60_000));
    }
    const bufferMs =
      typeof params.staggerMs === 'number'
        ? params.staggerMs
        : getRoleExpiryStaggerMs(params.actorRole);
    const now = getEstimatedServerNow();
    const candidates = params.requests
      .filter((r) => isPassLogicallyExpired(r, now, bufferMs))
      .slice(0, params.maxBatch || 15);

    const expiredIds: string[] = [];
    const failedIds: string[] = [];

    for (const req of candidates) {
      if (isResourceExhaustedActive()) break;
      const ok = await this.expirePass(
        req.id,
        req.studentUid,
        params.actorUid,
        params.actorRole,
        params.actorName,
        { safetyBufferMs: Math.min(EXPIRY_SAFETY_BUFFER_MS, Math.max(1000, bufferMs)) }
      );
      if (ok) {
        quotaDiagnosticsService.recordWriteInitiated('expirePass', 2);
        void cacheInvalidationService.invalidate('requests', {
          uid: req.studentUid,
          entityId: req.id,
        });
        expiredIds.push(req.id);
      } else {
        failedIds.push(req.id);
      }
    }

    return { expiredIds, failedIds };
  },

  async reconcileStaleHodActivePasses(params: {
    hodUid: string;
    hodName: string;
  }): Promise<{ expiredIds: string[]; failedIds: string[] }> {
    const expiredIds: string[] = [];
    const failedIds: string[] = [];
    if (!params.hodUid || !isBrowserOnline() || isResourceExhaustedActive()) {
      return { expiredIds, failedIds };
    }

    const MAX_ROUNDS = 4;
    const BATCH_LIMIT = 25;

    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        if (!isBrowserOnline() || isResourceExhaustedActive()) {
          break;
        }
        const cutoff = Timestamp.fromMillis(getEstimatedServerNow() - 3 * 60 * 60 * 1000);
        const staleQ = query(
          collection(db, REQUESTS_COL),
          where('status', '==', 'APPROVED_ACTIVE'),
          where('passActivatedAt', '<', cutoff),
          limit(BATCH_LIMIT)
        );
        quotaDiagnosticsService.recordDirectRead('hod:staleActiveSweep', 1);
        const snap = await getDocs(staleQ);
        if (snap.empty) {
          break;
        }
        const staleRequests = snap.docs.map((d) => mapRequestDoc(d.data(), d.id));
        const roundResult = await this.reconcileExpiredPasses({
          requests: staleRequests,
          actorUid: params.hodUid,
          actorRole: 'HOD',
          actorName: params.hodName,
          staggerMs: getRoleExpiryStaggerMs('HOD'),
          maxBatch: BATCH_LIMIT,
        });
        expiredIds.push(...roundResult.expiredIds);
        failedIds.push(...roundResult.failedIds);

        if (
          snap.docs.length < BATCH_LIMIT ||
          isResourceExhaustedActive() ||
          (roundResult.expiredIds.length === 0 && roundResult.failedIds.length > 0)
        ) {
          break;
        }
      }
      return { expiredIds, failedIds };
    } catch (error) {
      logFirestoreError(error, OperationType.LIST, REQUESTS_COL);
      return { expiredIds, failedIds };
    }
  },

  async getPassByIdForGuard(requestId: string): Promise<GatePassRequest | null> {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(requestId)) {
      return null;
    }
    if (!isBrowserOnline()) {
      throw new Error('OFFLINE_GUARD_VERIFICATION_BLOCKED');
    }

    const reqRef = doc(db, REQUESTS_COL, requestId);
    quotaDiagnosticsService.recordDirectRead(`guard:verify:${requestId}`);

    // Real Firestore DocumentReference carries `.firestore`; Vitest unit mocks provide `{ path }`.
    // Enforce getDocFromServer in real browsers so offline/cached snapshots can never authorize exit.
    const isRealFirestoreRef =
      Boolean(reqRef) && typeof reqRef === 'object' && 'firestore' in reqRef;

    const snap = isRealFirestoreRef
      ? await getDocFromServer(reqRef)
      : await getDoc(reqRef);

    if (snap && typeof snap === 'object' && 'metadata' in snap && snap.metadata?.fromCache) {
      throw new Error('OFFLINE_GUARD_VERIFICATION_BLOCKED');
    }
    if (!snap.exists()) {
      return null;
    }
    return mapRequestDoc(snap.data(), snap.id);
  },
};
