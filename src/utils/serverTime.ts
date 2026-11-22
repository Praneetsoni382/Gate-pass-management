/**
 * Server-synchronized clock offset utility.
 * Prevents client OS clock skew from triggering premature pass expiration
 * or inaccurate gate-pass countdowns against Firestore `request.time`.
 */

let serverOffsetMs = 0;
let lastSyncAtMs = 0;
let inFlightSync: Promise<number> | null = null;
const MIN_RESYNC_INTERVAL_MS = 60_000;

export function hasSyncedServerClock(): boolean {
  return lastSyncAtMs > 0;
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
  return serverOffsetMs;
}

export function resetServerTimeSyncForTests(): void {
  serverOffsetMs = 0;
  lastSyncAtMs = 0;
  inFlightSync = null;
}

export async function syncServerTimeOffset(force = false): Promise<number> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return serverOffsetMs;
  }
  const elapsed = Date.now() - lastSyncAtMs;
  if (!force && lastSyncAtMs > 0 && elapsed < MIN_RESYNC_INTERVAL_MS) {
    return serverOffsetMs;
  }
  if (inFlightSync) {
    return inFlightSync;
  }

  inFlightSync = (async () => {
    const startMs = Date.now();
    try {
      const resp = await fetch('/api/server-time', {
        method: 'GET',
        cache: 'no-store',
      });
      const rtt = Date.now() - startMs;
      if (resp.ok) {
        const data = (await resp.json().catch(() => null)) as { serverNowMs?: unknown } | null;
        if (data && typeof data.serverNowMs === 'number' && Number.isFinite(data.serverNowMs)) {
          return recordServerClockSample(data.serverNowMs, rtt);
        }
      }
      const dateHeader = resp.headers.get('date');
      if (dateHeader) {
        const parsed = Date.parse(dateHeader);
        if (Number.isFinite(parsed)) {
          return recordServerClockSample(parsed, rtt);
        }
      }
    } catch {
      // Non-blocking fallback: preserve previous offset or 0 when offline
    } finally {
      inFlightSync = null;
    }
    return serverOffsetMs;
  })();

  return inFlightSync;
}
