/**
 * Server-synchronized clock offset utility.
 * Prevents client OS clock skew from triggering premature pass expiration
 * or inaccurate gate-pass countdowns against Firestore `request.time`.
 */

let serverOffsetMs = 0;
let lastSyncAtMs = 0;
let inFlightSync: Promise<number> | null = null;
const MIN_RESYNC_INTERVAL_MS = 45_000;
const syncListeners = new Set<() => void>();

function notifySyncListeners(): void {
  for (const listener of syncListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

export function subscribeServerClockSync(listener: () => void): () => void {
  syncListeners.add(listener);
  return () => {
    syncListeners.delete(listener);
  };
}

export function hasSyncedServerClock(): boolean {
  return lastSyncAtMs > 0;
}

export function isServerClockStale(maxAgeMs = 120_000): boolean {
  if (lastSyncAtMs <= 0) return true;
  const elapsed = Date.now() - lastSyncAtMs;
  // Backward OS clock jump (elapsed < 0) or expired age must re-sync immediately
  return elapsed < 0 || elapsed >= maxAgeMs;
}

export function getServerTimeOffsetMs(): number {
  return serverOffsetMs;
}

export function getEstimatedServerNow(): number {
  return Date.now() + serverOffsetMs;
}

export function recordServerClockSample(
  serverNowMs: number,
  roundTripMs = 0
): number {
  if (!Number.isFinite(serverNowMs) || serverNowMs <= 0) {
    return serverOffsetMs;
  }
  const midpointClientMs = Date.now() - Math.max(0, Math.min(roundTripMs, 10_000)) / 2;
  serverOffsetMs = Math.round(serverNowMs - midpointClientMs);
  lastSyncAtMs = Date.now();
  notifySyncListeners();
  return serverOffsetMs;
}

export function resetServerTimeSyncForTests(): void {
  serverOffsetMs = 0;
  lastSyncAtMs = 0;
  inFlightSync = null;
  syncListeners.clear();
}

async function probeServerTimeEndpoint(url: string): Promise<boolean> {
  const startMs = Date.now();
  const resp = await fetch(url, {
    method: 'GET',
    cache: 'no-store',
  });
  const rtt = Date.now() - startMs;
  if (resp.ok) {
    const data = (await resp.json().catch(() => null)) as { serverNowMs?: unknown } | null;
    if (data && typeof data.serverNowMs === 'number' && Number.isFinite(data.serverNowMs)) {
      recordServerClockSample(data.serverNowMs, rtt);
      return true;
    }
  }
  const dateHeader = resp.headers.get('date');
  if (dateHeader) {
    const parsed = Date.parse(dateHeader);
    if (Number.isFinite(parsed) && parsed > 0) {
      recordServerClockSample(parsed, rtt);
      return true;
    }
  }
  return false;
}

export async function syncServerTimeOffset(force = false): Promise<number> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return serverOffsetMs;
  }
  const elapsed = Date.now() - lastSyncAtMs;
  if (!force && lastSyncAtMs > 0 && elapsed >= 0 && elapsed < MIN_RESYNC_INTERVAL_MS) {
    return serverOffsetMs;
  }
  if (inFlightSync) {
    return inFlightSync;
  }

  inFlightSync = (async () => {
    try {
      const syncedPrimary = await probeServerTimeEndpoint('/api/server-time').catch(() => false);
      if (!syncedPrimary) {
        await probeServerTimeEndpoint('/api/health').catch(() => false);
      }
    } finally {
      inFlightSync = null;
    }
    return serverOffsetMs;
  })();

  return inFlightSync;
}
