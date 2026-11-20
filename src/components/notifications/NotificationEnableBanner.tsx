import React from 'react';
import { BellRing, CheckCircle2, Info, RefreshCw, X } from 'lucide-react';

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
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl text-amber-900 text-xs sm:text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs no-print">
          <div className="flex items-start gap-2.5">
            <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">Browser permission granted, but push alert setup could not finish: </span>
              <span className="text-amber-800">{statusMessage}</span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
            <button
              type="button"
              disabled={busy}
              onClick={() => void onEnable()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
              <span>{busy ? 'Retrying…' : 'Retry'}</span>
            </button>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss notice"
              className="p-1.5 text-amber-600 hover:text-amber-900 rounded-lg hover:bg-amber-100 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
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

  // 3. Permission is 'default' — automatically pop up as a modal on every visit/sign-in
  // and immediately after profile completion until the user enables notifications.
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="enable-notif-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 no-print"
    >
      <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-blue-100 overflow-hidden animate-auth-fade-up">
        <div className="bg-gradient-to-r from-[#0b235a] to-[#1768eb] p-5 text-white flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-white/15 border border-white/25 text-yellow-300 flex items-center justify-center shrink-0">
              <BellRing className="w-6 h-6" />
            </div>
            <div>
              <h3 id="enable-notif-modal-title" className="font-extrabold text-base leading-tight">
                {justCompletedProfile
                  ? 'Profile Completed — Enable Alerts'
                  : 'Enable Browser Notifications'}
              </h3>
              <p className="text-xs text-blue-100 mt-0.5">
                SISTec Digital Gate Pass Real-Time Updates
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close notification prompt"
            className="p-1.5 rounded-xl text-blue-100 hover:bg-white/15 hover:text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-sm text-slate-700 leading-relaxed">
            {justCompletedProfile
              ? 'Your profile is now set up! Enable browser notifications so you immediately receive gate pass submission and approval alerts on this device.'
              : 'Stay updated on your gate pass requests. Enable notifications to receive instant TG and HOD approval updates—even when this tab is in the background.'}
          </p>

          {statusMessage && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs font-semibold text-amber-900">
              {statusMessage}
            </div>
          )}

          <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={onDismiss}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 transition-colors"
            >
              Not Now
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void onEnable()}
              className="min-h-[42px] px-5 py-2 rounded-xl bg-[#1768eb] hover:bg-[#0b235a] text-white text-xs font-extrabold shadow-md transition-colors disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              <BellRing className="w-4 h-4" />
              <span>{busy ? 'Activating…' : 'Enable Notifications'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
