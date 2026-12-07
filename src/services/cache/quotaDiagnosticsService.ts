import { getFirestorePersistenceInfo, type FirestorePersistenceMode } from '../../firebase';

export type DiagnosticEventType =
  | 'MEMORY_HIT'
  | 'IDB_HIT'
  | 'CACHE_MISS'
  | 'DEDUPED'
  | 'LISTENER_ATTACHED'
  | 'LISTENER_DEDUPED'
  | 'LISTENER_SNAPSHOT'
  | 'LISTENER_RECONNECT'
  | 'PHOTO_HIT'
  | 'PHOTO_DOWNLOAD'
  | 'PHOTO_LAZY_SKIP'
  | 'WRITE_INITIATED'
  | 'WRITE_SKIPPED'
  | 'INVALIDATION'
  | 'ERROR';

export interface DiagnosticEventItem {
  id: number;
  type: DiagnosticEventType;
  detail: string;
  at: number;
}

export interface QuotaDiagnosticsSnapshot {
  sessionStartedAt: number;
  uptimeMs: number;
  persistenceMode: FirestorePersistenceMode;
  clientReadsInitiated: number;
  cacheHitsMemory: number;
  cacheHitsIndexedDb: number;
  cacheMisses: number;
  deduplicatedRequestsPrevented: number;
  activeListeners: number;
  activeStreamKeys: string[];
  listenerAttachments: number;
  listenerDeduplications: number;
  listenerSnapshotsReceived: number;
  listenerSnapshotsFromCache: number;
  listenerReconnections: number;
  photoCacheHits: number;
  photoDownloads: number;
  photoLazySkips: number;
  writesInitiated: number;
  skippedRedundantWrites: number;
  invalidationsTriggered: number;
  failedOperations: number;
  cacheHitRatePct: number;
  recentEvents: DiagnosticEventItem[];
  disclaimer: string;
}

type DiagnosticsSubscriber = (snapshot: QuotaDiagnosticsSnapshot) => void;

const MAX_RECENT_EVENTS = 25;

class QuotaDiagnosticsCollector {
  private sessionStartedAt = Date.now();
  private clientReadsInitiated = 0;
  private cacheHitsMemory = 0;
  private cacheHitsIndexedDb = 0;
  private cacheMisses = 0;
  private deduplicatedRequestsPrevented = 0;
  private listenerAttachments = 0;
  private listenerDeduplications = 0;
  private listenerSnapshotsReceived = 0;
  private listenerSnapshotsFromCache = 0;
  private listenerReconnections = 0;
  private photoCacheHits = 0;
  private photoDownloads = 0;
  private photoLazySkips = 0;
  private writesInitiated = 0;
  private skippedRedundantWrites = 0;
  private invalidationsTriggered = 0;
  private failedOperations = 0;
  private activeStreamKeys = new Set<string>();
  private recentEvents: DiagnosticEventItem[] = [];
  private nextEventId = 1;
  private subscribers = new Set<DiagnosticsSubscriber>();

  private pushEvent(type: DiagnosticEventType, detail: string): void {
    const cleanDetail = String(detail || '').slice(0, 120);
    this.recentEvents.unshift({
      id: this.nextEventId++,
      type,
      detail: cleanDetail,
      at: Date.now(),
    });
    if (this.recentEvents.length > MAX_RECENT_EVENTS) {
      this.recentEvents.length = MAX_RECENT_EVENTS;
    }
    this.notify();
  }

  private notify(): void {
    if (this.subscribers.size === 0) return;
    const snap = this.getSnapshot();
    this.subscribers.forEach((cb) => {
      try {
        cb(snap);
      } catch {
        // Ignore UI subscriber failures
      }
    });
  }

  recordMemoryHit(detail: string): void {
    this.cacheHitsMemory += 1;
    this.pushEvent('MEMORY_HIT', detail);
  }

  recordIndexedDbHit(detail: string): void {
    this.cacheHitsIndexedDb += 1;
    this.pushEvent('IDB_HIT', detail);
  }

  recordCacheMissAndRead(detail: string, readCount = 1): void {
    this.cacheMisses += 1;
    this.clientReadsInitiated += Math.max(1, readCount);
    this.pushEvent('CACHE_MISS', detail);
  }

  recordDirectRead(detail: string, readCount = 1): void {
    this.clientReadsInitiated += Math.max(1, readCount);
    this.pushEvent('CACHE_MISS', detail);
  }

  recordDeduplicatedRequest(detail: string): void {
    this.deduplicatedRequestsPrevented += 1;
    this.pushEvent('DEDUPED', detail);
  }

  recordListenerAttach(streamKey: string, reused: boolean): void {
    this.activeStreamKeys.add(streamKey);
    if (reused) {
      this.listenerDeduplications += 1;
      this.pushEvent('LISTENER_DEDUPED', streamKey);
    } else {
      this.listenerAttachments += 1;
      this.pushEvent('LISTENER_ATTACHED', streamKey);
    }
  }

  recordListenerDetach(streamKey: string): void {
    this.activeStreamKeys.delete(streamKey);
    this.notify();
  }

  recordListenerSnapshot(streamKey: string, fromCache: boolean): void {
    this.listenerSnapshotsReceived += 1;
    if (fromCache) {
      this.listenerSnapshotsFromCache += 1;
    } else {
      this.clientReadsInitiated += 1;
    }
    this.pushEvent('LISTENER_SNAPSHOT', `${streamKey} (${fromCache ? 'cache' : 'server'})`);
  }

  recordListenerReconnect(streamKey: string): void {
    this.listenerReconnections += 1;
    this.pushEvent('LISTENER_RECONNECT', streamKey);
  }

  recordPhotoHit(detail: string): void {
    this.photoCacheHits += 1;
    this.pushEvent('PHOTO_HIT', detail);
  }

  recordPhotoDownload(detail: string): void {
    this.photoDownloads += 1;
    this.clientReadsInitiated += 1;
    this.pushEvent('PHOTO_DOWNLOAD', detail);
  }

  recordPhotoLazySkip(detail: string): void {
    this.photoLazySkips += 1;
    this.pushEvent('PHOTO_LAZY_SKIP', detail);
  }

  recordWriteInitiated(detail: string, writeCount = 1): void {
    this.writesInitiated += Math.max(1, writeCount);
    this.pushEvent('WRITE_INITIATED', detail);
  }

  recordWriteSkipped(detail: string): void {
    this.skippedRedundantWrites += 1;
    this.pushEvent('WRITE_SKIPPED', detail);
  }

  recordInvalidation(detail: string): void {
    this.invalidationsTriggered += 1;
    this.pushEvent('INVALIDATION', detail);
  }

  recordError(detail: string): void {
    this.failedOperations += 1;
    this.pushEvent('ERROR', detail);
  }

  getSnapshot(): QuotaDiagnosticsSnapshot {
    const totalHits = this.cacheHitsMemory + this.cacheHitsIndexedDb + this.photoCacheHits;
    const totalLookups = totalHits + this.cacheMisses + this.photoDownloads;
    const cacheHitRatePct =
      totalLookups > 0 ? Math.round((totalHits / totalLookups) * 1000) / 10 : 0;

    return {
      sessionStartedAt: this.sessionStartedAt,
      uptimeMs: Math.max(0, Date.now() - this.sessionStartedAt),
      persistenceMode: getFirestorePersistenceInfo().mode,
      clientReadsInitiated: this.clientReadsInitiated,
      cacheHitsMemory: this.cacheHitsMemory,
      cacheHitsIndexedDb: this.cacheHitsIndexedDb,
      cacheMisses: this.cacheMisses,
      deduplicatedRequestsPrevented: this.deduplicatedRequestsPrevented,
      activeListeners: this.activeStreamKeys.size,
      activeStreamKeys: Array.from(this.activeStreamKeys).sort(),
      listenerAttachments: this.listenerAttachments,
      listenerDeduplications: this.listenerDeduplications,
      listenerSnapshotsReceived: this.listenerSnapshotsReceived,
      listenerSnapshotsFromCache: this.listenerSnapshotsFromCache,
      listenerReconnections: this.listenerReconnections,
      photoCacheHits: this.photoCacheHits,
      photoDownloads: this.photoDownloads,
      photoLazySkips: this.photoLazySkips,
      writesInitiated: this.writesInitiated,
      skippedRedundantWrites: this.skippedRedundantWrites,
      invalidationsTriggered: this.invalidationsTriggered,
      failedOperations: this.failedOperations,
      cacheHitRatePct,
      recentEvents: [...this.recentEvents],
      disclaimer:
        'Client-side telemetry only (zero backend writes). Billed document reads depend on query document counts and security-rule evaluations.',
    };
  }

  subscribe(cb: DiagnosticsSubscriber): () => void {
    this.subscribers.add(cb);
    cb(this.getSnapshot());
    return () => {
      this.subscribers.delete(cb);
    };
  }

  reset(): void {
    this.sessionStartedAt = Date.now();
    this.clientReadsInitiated = 0;
    this.cacheHitsMemory = 0;
    this.cacheHitsIndexedDb = 0;
    this.cacheMisses = 0;
    this.deduplicatedRequestsPrevented = 0;
    this.listenerAttachments = 0;
    this.listenerDeduplications = 0;
    this.listenerSnapshotsReceived = 0;
    this.listenerSnapshotsFromCache = 0;
    this.listenerReconnections = 0;
    this.photoCacheHits = 0;
    this.photoDownloads = 0;
    this.photoLazySkips = 0;
    this.writesInitiated = 0;
    this.skippedRedundantWrites = 0;
    this.invalidationsTriggered = 0;
    this.failedOperations = 0;
    this.recentEvents = [];
    this.notify();
  }
}

export const quotaDiagnosticsService = new QuotaDiagnosticsCollector();
