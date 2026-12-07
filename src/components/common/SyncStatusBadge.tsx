import React from 'react';
import { Cloud, CloudOff, RefreshCw } from 'lucide-react';
import type { StreamSyncMetadata } from '../../services/cache';

interface SyncStatusBadgeProps {
  meta?: StreamSyncMetadata;
  variant?: 'light' | 'dark';
}

export const SyncStatusBadge: React.FC<SyncStatusBadgeProps> = ({
  meta,
  variant = 'light',
}) => {
  if (!meta) return null;

  if (meta.isOffline) {
    return (
      <span
        title="Working offline with cached records; live updates resume when connected."
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold border whitespace-nowrap ${
          variant === 'dark'
            ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
            : 'bg-amber-50 border-amber-200 text-amber-800'
        }`}
      >
        <CloudOff className="w-3.5 h-3.5 shrink-0" />
        <span>Offline</span>
      </span>
    );
  }

  if (meta.hasPendingWrites) {
    return (
      <span
        title="Pending local changes are synchronizing with the server."
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold border whitespace-nowrap ${
          variant === 'dark'
            ? 'bg-blue-500/20 border-blue-300/40 text-blue-100'
            : 'bg-blue-50 border-blue-200 text-blue-800'
        }`}
      >
        <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
        <span>Syncing</span>
      </span>
    );
  }

  if (meta.fromCache) {
    return (
      <span
        title="Displaying instant local cache while verifying latest updates."
        className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border whitespace-nowrap ${
          variant === 'dark'
            ? 'bg-white/10 border-white/20 text-blue-100'
            : 'bg-slate-100 border-slate-200 text-slate-700'
        }`}
      >
        <Cloud className="w-3 h-3 shrink-0" />
        <span>Cached</span>
      </span>
    );
  }

  if (!meta.lastSyncedAt) return null;

  return (
    <span
      title="Connected and synchronized with live updates."
      className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border whitespace-nowrap ${
        variant === 'dark'
          ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-100'
          : 'bg-emerald-50 border-emerald-200 text-emerald-800'
      }`}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
      <span>Synced</span>
    </span>
  );
};
