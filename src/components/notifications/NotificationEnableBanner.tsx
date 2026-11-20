import React from 'react';
import { BellRing, CheckCircle2, Info, X } from 'lucide-react';

interface NotificationEnableBannerProps {
  permission: NotificationPermission | 'unsupported';
  supported: boolean;
  dismissed: boolean;
  busy: boolean;
  justActivated?: boolean;
  justCompletedProfile?: boolean;
  statusMessage?: string | null;
  onEnable: () => Promise<void>;
  onDismiss: () => void;
  onDismissSuccess?: () => void;
}

export const NotificationEnableBanner: React.FC<NotificationEnableBannerProps> = ({
  permission,
  supported,
  dismissed,
  busy,
  justActivated = false,
  justCompletedProfile = false,
  statusMessage,
  onEnable,
  onDismiss,
  onDismissSuccess,
}) => {
  // 1. Always show clear confirmation immediately after notifications are successfully activated
  if (justActivated) {
    return (
      <div className="p-3.5 sm:p-4 bg-emerald-50 border border-emerald-300 rounded-2xl text-emerald-950 text-xs sm:text-sm flex items-center justify-between gap-3 shadow-xs no-print">
        <div className="flex items-start gap-2.5">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-extrabold text-emerald-900">
              Notifications Successfully Activated!
            </p>
            <p className="text-xs text-emerald-800 mt-0.5">
              {statusMessage ||
                'Browser push notifications are now active on this device. You will receive instant gate pass updates.'}
            </p>
          </div>
        </div>
        {onDismissSuccess && (
          <button
            type="button"
            onClick={onDismissSuccess}
            aria-label="Dismiss activation notice"
            className="p-1.5 text-emerald-700 hover:text-emerald-950 rounded-lg hover:bg-emerald-100 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
    );
  }

  // 2. If browser permission is granted, only surface an alert if FCM token registration failed
  if (permission === 'granted') {
    if (statusMessage && !dismissed) {
      return (
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl text-amber-900 text-xs sm:text-sm flex items-center justify-between gap-3 shadow-xs no-print">
          <div className="flex items-start gap-2.5">
            <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">Browser permission granted, but FCM push setup needs attention: </span>
              <span className="text-amber-800">{statusMessage}</span>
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
    return null;
  }

  if (dismissed || !supported || permission === 'unsupported') {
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
    <div className="p-3.5 sm:p-4 bg-gradient-to-r from-[#eef4ff] via-white to-[#fffbeb] border-2 border-blue-300 rounded-2xl shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 no-print">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-[#0b235a] text-yellow-400 flex items-center justify-center shrink-0 shadow-xs">
          <BellRing className="w-4 h-4" />
        </div>
        <div className="space-y-0.5">
          <p className="text-xs sm:text-sm font-extrabold text-[#0b235a] leading-snug">
            {justCompletedProfile
              ? 'Profile completed! Enable browser notifications now to receive instant gate pass approval alerts.'
              : 'Stay updated on your gate pass requests. Enable notifications to receive important approval updates instantly.'}
          </p>
          {statusMessage && (
            <p className="text-[11px] font-semibold text-amber-700">{statusMessage}</p>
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
          {busy ? 'Activating…' : 'Enable Notifications'}
        </button>
      </div>
    </div>
  );
};
