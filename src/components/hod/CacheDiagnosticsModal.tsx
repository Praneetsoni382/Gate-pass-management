import React, { useEffect, useState } from 'react';
import { Activity, Database, HardDrive, RefreshCw, ShieldCheck, X } from 'lucide-react';
import {
  cacheInvalidationService,
  indexedDbService,
  quotaDiagnosticsService,
  type IndexedDbHealth,
  type QuotaDiagnosticsSnapshot,
} from '../../services/cache';
import { getPhotoCacheSize } from '../../services/photoService';

interface CacheDiagnosticsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onClearLocalCaches?: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const CacheDiagnosticsModal: React.FC<CacheDiagnosticsModalProps> = ({
  isOpen,
  onClose,
  onClearLocalCaches,
}) => {
  const [snapshot, setSnapshot] = useState<QuotaDiagnosticsSnapshot>(() =>
    quotaDiagnosticsService.getSnapshot()
  );
  const [idbHealth, setIdbHealth] = useState<IndexedDbHealth | null>(null);
  const [clearing, setClearing] = useState(false);

  const refreshHealth = async () => {
    const health = indexedDbService.getHealth();
    const stats = await indexedDbService.getStorageStats();
    setIdbHealth({ ...health, ...stats });
    setSnapshot(quotaDiagnosticsService.getSnapshot());
  };

  useEffect(() => {
    if (!isOpen) return;
    const unsub = quotaDiagnosticsService.subscribe(setSnapshot);
    void refreshHealth();
    return () => unsub();
  }, [isOpen]);

  if (!isOpen) return null;

  const handleClearCaches = async () => {
    setClearing(true);
    try {
      await cacheInvalidationService.invalidate(
        [
          'batches',
          'tgDirectory',
          'students',
          'tgs',
          'guards',
          'hodCounts',
          'requests',
          'photos',
        ],
        { broadcast: true }
      );
      await refreshHealth();
      onClearLocalCaches?.();
    } finally {
      setClearing(false);
    }
  };

  const persistenceLabel =
    snapshot.persistenceMode === 'multi-tab-indexeddb'
      ? 'Multi-Tab Persistent Local Cache'
      : snapshot.persistenceMode === 'single-tab-indexeddb'
      ? 'Single-Tab Persistent Local Cache'
      : 'In-Memory Session Cache';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden my-6">
        <div className="bg-[#07266b] text-white px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Activity className="w-5 h-5 text-[#FFBE16]" />
            <div>
              <h3 className="font-black text-base">Local Cache & Sync Diagnostics</h3>
              <p className="text-xs text-blue-100/90 font-semibold">
                Real-time client telemetry for quota optimization (zero server writes)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close diagnostics"
            className="p-1.5 rounded-lg text-blue-100 hover:text-white hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-5 text-xs">
          {/* Persistence & Hit Rate Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
              <div className="font-bold text-emerald-800">Cache Hit Rate</div>
              <div className="text-2xl font-black text-emerald-950 tabular-nums mt-1">
                {snapshot.cacheHitRatePct}%
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200">
              <div className="font-bold text-blue-800">Memory + IDB Hits</div>
              <div className="text-2xl font-black text-blue-950 tabular-nums mt-1">
                {snapshot.cacheHitsMemory + snapshot.cacheHitsIndexedDb}
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
              <div className="font-bold text-amber-800">Network Reads</div>
              <div className="text-2xl font-black text-amber-950 tabular-nums mt-1">
                {snapshot.clientReadsInitiated}
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-indigo-50 border border-indigo-200">
              <div className="font-bold text-indigo-800">Deduped Calls</div>
              <div className="text-2xl font-black text-indigo-950 tabular-nums mt-1">
                {snapshot.deduplicatedRequestsPrevented + snapshot.listenerDeduplications}
              </div>
            </div>
          </div>

          {/* Persistence & Active Streams */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
              <div className="flex items-center gap-2 font-extrabold text-[#0b235a]">
                <Database className="w-4 h-4 text-[#1768eb]" />
                <span>Persistence & Storage Engine</span>
              </div>
              <div className="text-slate-700 font-bold">{persistenceLabel}</div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-600 pt-1">
                <span>IndexedDB Status:</span>
                <span className="font-bold text-slate-900">
                  {idbHealth?.available ? `Ready (v${idbHealth.schemaVersion})` : 'Memory fallback'}
                </span>
                <span>Cached Entries:</span>
                <span className="font-mono font-bold text-slate-900">
                  {idbHealth?.totalEntries ?? 0} ({formatBytes(idbHealth?.totalBytesEstimate ?? 0)})
                </span>
                <span>Photo Memory LRU:</span>
                <span className="font-mono font-bold text-slate-900">
                  {getPhotoCacheSize()} / 60 slots
                </span>
                <span>Photo Hits / Skips:</span>
                <span className="font-mono font-bold text-slate-900">
                  {snapshot.photoCacheHits} hits / {snapshot.photoLazySkips} lazy
                </span>
              </div>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
              <div className="flex items-center gap-2 font-extrabold text-[#0b235a]">
                <HardDrive className="w-4 h-4 text-[#1768eb]" />
                <span>Realtime Stream & Write Efficiency</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px] text-slate-600">
                <span>Active Listeners:</span>
                <span className="font-mono font-bold text-slate-900">
                  {snapshot.activeListeners} ({snapshot.listenerDeduplications} shared)
                </span>
                <span>Snapshots (Cache / Server):</span>
                <span className="font-mono font-bold text-slate-900">
                  {snapshot.listenerSnapshotsFromCache} /{' '}
                  {Math.max(0, snapshot.listenerSnapshotsReceived - snapshot.listenerSnapshotsFromCache)}
                </span>
                <span>Writes Initiated:</span>
                <span className="font-mono font-bold text-slate-900">
                  {snapshot.writesInitiated}
                </span>
                <span>Redundant Writes Skipped:</span>
                <span className="font-mono font-bold text-emerald-700">
                  {snapshot.skippedRedundantWrites}
                </span>
              </div>
              {snapshot.activeStreamKeys.length > 0 && (
                <div className="pt-1 border-t border-slate-200/80 text-[10px] font-mono text-slate-500 truncate">
                  Streams: {snapshot.activeStreamKeys.join(', ')}
                </div>
              )}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-blue-50/70 border border-blue-100 text-[11px] text-slate-700 flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-[#1768eb] shrink-0 mt-0.5" />
            <span>{snapshot.disclaimer}</span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void refreshHealth()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 font-extrabold text-[#0b235a]"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh Stats</span>
              </button>
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleClearCaches()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 font-extrabold text-rose-800 disabled:opacity-50"
              >
                <span>{clearing ? 'Clearing…' : 'Clear Local Cache'}</span>
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-[#07266b] hover:bg-[#0b348d] text-white font-extrabold"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
