import type { Unsubscribe } from 'firebase/firestore';
import { isBrowserOnline } from '../../firebase';
import { quotaDiagnosticsService } from './quotaDiagnosticsService';

export interface StreamSyncMetadata {
  fromCache: boolean;
  hasPendingWrites: boolean;
  isOffline: boolean;
  lastSyncedAt: number | null;
}

interface ManagedStream<T> {
  streamKey: string;
  subscribers: Map<
    number,
    {
      onData: (data: T, meta: StreamSyncMetadata) => void;
      onSyncMeta?: (meta: StreamSyncMetadata) => void;
      onError?: (error: unknown) => void;
    }
  >;
  hasData: boolean;
  lastData: T | undefined;
  lastMeta: StreamSyncMetadata;
  unsubscribeSource: Unsubscribe | null;
  reconnecting: boolean;
  gracePeriodMs: number;
  graceTimer: ReturnType<typeof setTimeout> | null;
}

type SyncStateGlobalListener = (meta: StreamSyncMetadata) => void;

class FirestoreListenerManager {
  private streams = new Map<string, ManagedStream<unknown>>();
  private nextSubscriberId = 1;
  private globalMetaListeners = new Set<SyncStateGlobalListener>();
  private aggregateMeta: StreamSyncMetadata = {
    fromCache: false,
    hasPendingWrites: false,
    isOffline: !isBrowserOnline(),
    lastSyncedAt: null,
  };
  private onlineHooked = false;

  private ensureOnlineListeners(): void {
    if (this.onlineHooked || typeof window === 'undefined') return;
    this.onlineHooked = true;
    const handleNetworkChange = () => {
      this.aggregateMeta = {
        ...this.aggregateMeta,
        isOffline: !isBrowserOnline(),
      };
      this.notifyGlobalMeta();
    };
    window.addEventListener('online', handleNetworkChange);
    window.addEventListener('offline', handleNetworkChange);
  }

  private notifyGlobalMeta(): void {
    const copy = { ...this.aggregateMeta };
    this.globalMetaListeners.forEach((cb) => {
      try {
        cb(copy);
      } catch {
        // Ignore subscriber error
      }
    });
  }

  private updateAggregateMetaFromStreams(): void {
    let anyFromCache = false;
    let anyPendingWrites = false;
    let latestSynced = this.aggregateMeta.lastSyncedAt;

    for (const stream of this.streams.values()) {
      if (stream.lastMeta.fromCache) anyFromCache = true;
      if (stream.lastMeta.hasPendingWrites) anyPendingWrites = true;
      if (
        stream.lastMeta.lastSyncedAt &&
        (!latestSynced || stream.lastMeta.lastSyncedAt > latestSynced)
      ) {
        latestSynced = stream.lastMeta.lastSyncedAt;
      }
    }

    this.aggregateMeta = {
      fromCache: anyFromCache,
      hasPendingWrites: anyPendingWrites,
      isOffline: !isBrowserOnline(),
      lastSyncedAt: latestSynced,
    };
    this.notifyGlobalMeta();
  }

  subscribe<T>(
    streamKey: string,
    attachSource: (
      emit: (data: T, meta?: Partial<StreamSyncMetadata>) => void,
      emitError: (error: unknown) => void
    ) => Unsubscribe,
    onData: (data: T, meta: StreamSyncMetadata) => void,
    options?: {
      initialCachedValue?: T;
      gracePeriodMs?: number;
      onSyncMeta?: (meta: StreamSyncMetadata) => void;
      onError?: (error: unknown) => void;
    }
  ): Unsubscribe {
    this.ensureOnlineListeners();

    const subId = this.nextSubscriberId++;
    let stream = this.streams.get(streamKey) as ManagedStream<T> | undefined;
    const reused = Boolean(stream);
    const requestedGraceMs = Math.max(0, options?.gracePeriodMs ?? 0);

    if (!stream) {
      stream = {
        streamKey,
        subscribers: new Map(),
        hasData: options?.initialCachedValue !== undefined,
        lastData: options?.initialCachedValue,
        lastMeta: {
          fromCache: options?.initialCachedValue !== undefined,
          hasPendingWrites: false,
          isOffline: !isBrowserOnline(),
          lastSyncedAt: null,
        },
        unsubscribeSource: null,
        reconnecting: false,
        gracePeriodMs: requestedGraceMs,
        graceTimer: null,
      };
      this.streams.set(streamKey, stream as ManagedStream<unknown>);
    } else {
      if (stream.graceTimer !== null) {
        clearTimeout(stream.graceTimer);
        stream.graceTimer = null;
      }
      stream.gracePeriodMs = Math.max(stream.gracePeriodMs, requestedGraceMs);
    }

    stream.subscribers.set(subId, {
      onData,
      onSyncMeta: options?.onSyncMeta,
      onError: options?.onError,
    });

    quotaDiagnosticsService.recordListenerAttach(streamKey, reused);

    // Immediately hydrate with already cached stream payload or warm IndexedDB seed
    if (stream.hasData && stream.lastData !== undefined) {
      onData(stream.lastData, { ...stream.lastMeta });
      options?.onSyncMeta?.({ ...stream.lastMeta });
    }

    if (!reused) {
      const targetStream = stream;
      const emit = (data: T, metaOverride?: Partial<StreamSyncMetadata>) => {
        const fromCache = Boolean(metaOverride?.fromCache);
        const hasPendingWrites = Boolean(metaOverride?.hasPendingWrites);
        const now = Date.now();
        const nextMeta: StreamSyncMetadata = {
          fromCache,
          hasPendingWrites,
          isOffline: !isBrowserOnline(),
          lastSyncedAt: !fromCache ? now : targetStream.lastMeta.lastSyncedAt,
        };
        targetStream.hasData = true;
        targetStream.lastData = data;
        targetStream.lastMeta = nextMeta;

        quotaDiagnosticsService.recordListenerSnapshot(streamKey, fromCache);
        this.updateAggregateMetaFromStreams();

        targetStream.subscribers.forEach((sub) => {
          try {
            sub.onData(data, { ...nextMeta });
            sub.onSyncMeta?.({ ...nextMeta });
          } catch {
            // Isolate individual React subscriber errors
          }
        });
      };

      const emitError = (err: unknown) => {
        quotaDiagnosticsService.recordError(`listener:${streamKey}`);
        targetStream.subscribers.forEach((sub) => {
          try {
            sub.onError?.(err);
          } catch {
            // Ignore handler failure
          }
        });
      };

      targetStream.unsubscribeSource = attachSource(emit, emitError);
    }

    let cleanedUp = false;
    return () => {
      if (cleanedUp) return;
      cleanedUp = true;

      const current = this.streams.get(streamKey);
      if (!current) return;
      current.subscribers.delete(subId);
      if (current.subscribers.size === 0) {
        const detachNow = () => {
          const latest = this.streams.get(streamKey);
          if (!latest || latest.subscribers.size > 0) return;
          if (latest.graceTimer !== null) {
            clearTimeout(latest.graceTimer);
            latest.graceTimer = null;
          }
          try {
            latest.unsubscribeSource?.();
          } catch {
            // Ignore unsubscribe errors
          }
          this.streams.delete(streamKey);
          quotaDiagnosticsService.recordListenerDetach(streamKey);
          this.updateAggregateMetaFromStreams();
        };

        if (current.gracePeriodMs > 0) {
          if (current.graceTimer !== null) {
            clearTimeout(current.graceTimer);
          }
          current.graceTimer = setTimeout(detachNow, current.gracePeriodMs);
        } else {
          detachNow();
        }
      }
    };
  }

  recordReconnect(streamKey: string): void {
    quotaDiagnosticsService.recordListenerReconnect(streamKey);
  }

  unsubscribeByPrefix(prefix: string): number {
    let count = 0;
    for (const [key, stream] of Array.from(this.streams.entries())) {
      if (key.startsWith(prefix)) {
        if (stream.graceTimer !== null) {
          clearTimeout(stream.graceTimer);
          stream.graceTimer = null;
        }
        try {
          stream.unsubscribeSource?.();
        } catch {
          // Ignore unsubscribe failures
        }
        this.streams.delete(key);
        quotaDiagnosticsService.recordListenerDetach(key);
        count += 1;
      }
    }
    this.updateAggregateMetaFromStreams();
    return count;
  }

  unsubscribeAll(): number {
    let count = 0;
    for (const [key, stream] of Array.from(this.streams.entries())) {
      if (stream.graceTimer !== null) {
        clearTimeout(stream.graceTimer);
        stream.graceTimer = null;
      }
      try {
        stream.unsubscribeSource?.();
      } catch {
        // Ignore unsubscribe failures
      }
      this.streams.delete(key);
      quotaDiagnosticsService.recordListenerDetach(key);
      count += 1;
    }
    this.aggregateMeta = {
      fromCache: false,
      hasPendingWrites: false,
      isOffline: !isBrowserOnline(),
      lastSyncedAt: null,
    };
    this.notifyGlobalMeta();
    return count;
  }

  getActiveStreamCount(): number {
    return this.streams.size;
  }

  getActiveStreamKeys(): string[] {
    return Array.from(this.streams.keys()).sort();
  }

  getAggregateSyncMeta(): StreamSyncMetadata {
    return { ...this.aggregateMeta };
  }

  subscribeAggregateSyncMeta(listener: SyncStateGlobalListener): () => void {
    this.ensureOnlineListeners();
    this.globalMetaListeners.add(listener);
    listener({ ...this.aggregateMeta });
    return () => {
      this.globalMetaListeners.delete(listener);
    };
  }
}

export const listenerManager = new FirestoreListenerManager();
