import React from 'react';
import { BellRing, Info, X } from 'lucide-react';

interface NotificationEnableBannerProps {
  permission: NotificationPermission | 'unsupported';
  supported: boolean;
  dismissed: boolean;
  busy: boolean;
  statusMessage?: string | null;
  onEnable: () => Promise<void>;
  onDismiss: () => void;
}

export const NotificationEnableBanner: React.FC<NotificationEnableBannerProps> = ({
  permission,
  supported,
  dismissed,
  busy,
  statusMessage,
  onEnable,
  onDismiss,
}) => {
  if (dismissed || permission === 'granted') {
    return null;
  }

  if (!supported || permission === 'unsupported') {
    return null;
  }

  if (permission === 'denied') {
    return (
      <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl text-amber-900 text-xs sm:text-sm flex items-center justify-between gap-3 shadow-xs no-print">
        <div className="flex items-start gap-2.5">
          <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Browser push notifications are currently blocked. </span>
            <span className="text-amber-800">
              Enable notifications in your browser site settings to receive instant gate pass alerts. Your in-app notification inbox remains active.
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notice"
          className="p-1.5 text-amber-600 hover:text-amber-900 rounded-lg hover:bg-amber-100 shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return (
    <div className="p-3.5 sm:p-4 bg-gradient-to-r from-[#eef4ff] via-white to-[#fffbeb] border border-blue-200 rounded-2xl shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 no-print">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-[#0b235a] text-yellow-400 flex items-center justify-center shrink-0 shadow-xs">
          <BellRing className="w-4 h-4" />
        </div>
        <div className="space-y-0.5">
          <p className="text-xs sm:text-sm font-bold text-[#0b235a] leading-snug">
            Stay updated on your gate pass requests. Enable notifications to receive important approval updates instantly.
          </p>
          {statusMessage && (
            <p className="text-[11px] font-semibold text-slate-600">{statusMessage}</p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
        <button
          type="button"
          onClick={onDismiss}
          className="min-h-[38px] px-3 py-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 transition-colors"
        >
          Not Now
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void onEnable()}
          className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[#1768eb] hover:bg-[#0b235a] text-white text-xs font-extrabold shadow-sm transition-colors disabled:opacity-50"
        >
          {busy ? 'Enabling…' : 'Enable Notifications'}
        </button>
      </div>
    </div>
  );
};
