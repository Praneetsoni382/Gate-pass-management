import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BellOff,
  BellRing,
  CheckCircle2,
  Clock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  DEFAULT_SILENCE_DURATION_MS,
  PendingRequestAlertSnapshot,
} from '../../services/pendingRequestAlertService';

interface PendingSoundAlertControlProps {
  snapshot: PendingRequestAlertSnapshot;
  roleLabel: 'TG' | 'HOD';
  showJumpToPending?: boolean;
  onJumpToPending?: () => void;
  onEnableSound: () => Promise<boolean> | void;
  onToggleMute: () => void;
  onPlayTestBeep: () => void;
  onVolumeChange: (volume: number) => void;
  onSilenceTemporarily: (durationMs?: number) => void;
  onClearSilence: () => void;
}

function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const PendingSoundAlertControl: React.FC<PendingSoundAlertControlProps> = ({
  snapshot,
  roleLabel,
  showJumpToPending = false,
  onJumpToPending,
  onEnableSound,
  onToggleMute,
  onPlayTestBeep,
  onVolumeChange,
  onSilenceTemporarily,
  onClearSilence,
}) => {
  const [enabling, setEnabling] = useState(false);
  const [silenceRemainingMs, setSilenceRemainingMs] = useState<number>(0);

  useEffect(() => {
    if (!snapshot.isSilenced || snapshot.silencedUntil === null) {
      setSilenceRemainingMs(0);
      return;
    }

    const updateRemaining = () => {
      const remaining = Math.max(0, (snapshot.silencedUntil ?? 0) - Date.now());
      setSilenceRemainingMs(remaining);
    };

    updateRemaining();
    const id = setInterval(updateRemaining, 1000);
    return () => clearInterval(id);
  }, [snapshot.isSilenced, snapshot.silencedUntil]);

  const {
    pendingCount,
    audioSupported,
    soundEnabled,
    audioUnlocked,
    muted,
    isSilenced,
    isBeeping,
    volume,
    intervalMs,
    lastError,
  } = snapshot;

  const isArmedAndUnlocked = audioSupported && soundEnabled && audioUnlocked;
  const needsEnableClick = audioSupported && (!soundEnabled || !audioUnlocked);
  const intervalSeconds = Math.max(1, Math.round(intervalMs / 1000));

  const actionCountText =
    pendingCount === 1 ? '1 ACTION REQUIRED' : `${pendingCount} ACTIONS REQUIRED`;

  const containerTone =
    pendingCount > 0 && isBeeping
      ? 'bg-rose-50/95 border-rose-300 shadow-sm shadow-rose-900/5'
      : pendingCount > 0
      ? 'bg-amber-50/95 border-amber-300 shadow-xs'
      : isArmedAndUnlocked && !muted
      ? 'bg-white border-emerald-200/90 shadow-xs'
      : 'bg-white border-slate-200 shadow-xs';

  const handleEnableClick = async () => {
    if (enabling) return;
    setEnabling(true);
    try {
      await onEnableSound();
    } finally {
      setEnabling(false);
    }
  };

  let statusHeadline = '';
  let statusDetail = '';

  if (!audioSupported) {
    statusHeadline = 'Web Audio Unavailable';
    statusDetail =
      'This browser does not support programmatic audio alerts. Visual pending badges and push alerts remain active.';
  } else if (!soundEnabled) {
    statusHeadline = 'Audible Pending Alerts Ready';
    statusDetail =
      pendingCount > 0
        ? `Click "ENABLE NOTIFICATION SOUND" to activate continuous ${intervalSeconds}s audible beeps until ${roleLabel} actions are completed.`
        : `Click "ENABLE NOTIFICATION SOUND" to arm continuous ${intervalSeconds}s audible alerts when requests await ${roleLabel} action.`;
  } else if (!audioUnlocked) {
    statusHeadline = 'Browser Requires Sound Reactivation';
    statusDetail =
      pendingCount > 0
        ? `Pending requests are waiting. Click "ENABLE NOTIFICATION SOUND" to resume audible beeps for this session.`
        : `Browser autoplay policy paused audio after reload. Click "ENABLE NOTIFICATION SOUND" to reactivate.`;
  } else if (muted) {
    statusHeadline = 'Notification Sound Muted';
    statusDetail =
      pendingCount > 0
        ? 'Audible beeps are muted on this device while actionable requests remain pending.'
        : 'Sound preference saved. Unmute anytime to resume audible pending alerts.';
  } else if (isSilenced) {
    statusHeadline = `Temporarily Silenced (${formatCountdown(silenceRemainingMs)})`;
    statusDetail =
      'Local alarm paused temporarily without modifying any request. Beeping resumes automatically if items remain pending.';
  } else if (isBeeping && pendingCount > 0) {
    statusHeadline = `Continuous Audible Alert Active (Every ${intervalSeconds}s)`;
    statusDetail = `Beeping every ${intervalSeconds} seconds until all ${pendingCount} pending ${roleLabel} ${
      pendingCount === 1 ? 'request is' : 'requests are'
    } resolved.`;
  } else {
    statusHeadline = 'Audible Alerts Enabled';
    statusDetail = `Monitoring real-time ${roleLabel} queue. Sound will beep every ${intervalSeconds}s when action is needed.`;
  }

  return (
    <section
      aria-label="Continuous Pending Request Audible Alert Controls"
      className={`rounded-2xl border p-3.5 sm:p-4 transition-colors no-print ${containerTone}`}
    >
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3.5">
        {/* Left: Status Icon + Action Counter + Description */}
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 mt-0.5 ${
              !audioSupported
                ? 'bg-slate-100 text-slate-600'
                : pendingCount > 0 && isBeeping
                ? 'bg-rose-600 text-white animate-pulse'
                : pendingCount > 0
                ? 'bg-amber-500 text-white'
                : isArmedAndUnlocked && !muted
                ? 'bg-emerald-600 text-white'
                : 'bg-[#0b235a]/10 text-[#0b235a]'
            }`}
          >
            {!audioSupported ? (
              <AlertTriangle className="w-5 h-5" />
            ) : muted || isSilenced ? (
              <VolumeX className="w-5 h-5" />
            ) : pendingCount > 0 && isBeeping ? (
              <BellRing className="w-5 h-5" />
            ) : isArmedAndUnlocked ? (
              <CheckCircle2 className="w-5 h-5" />
            ) : (
              <Volume2 className="w-5 h-5" />
            )}
          </div>

          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-lg text-[11px] font-black tracking-wide uppercase tabular-nums ${
                  pendingCount > 0
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'bg-slate-100 text-slate-700 border border-slate-200'
                }`}
              >
                {actionCountText}
              </span>

              {isArmedAndUnlocked && !muted && !isSilenced && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-extrabold">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                  <span>{isBeeping ? 'Beeping Active' : 'Sound Armed'}</span>
                </span>
              )}

              {muted && isArmedAndUnlocked && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 border border-slate-300 text-slate-700 text-[11px] font-extrabold">
                  <VolumeX className="w-3 h-3" />
                  <span>Muted</span>
                </span>
              )}

              {isSilenced && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-extrabold tabular-nums">
                  <Clock className="w-3 h-3" />
                  <span>Silenced {formatCountdown(silenceRemainingMs)}</span>
                </span>
              )}
            </div>

            <p className="text-sm font-extrabold text-[#0b235a] leading-snug">
              {statusHeadline}
            </p>
            <p className="text-xs text-slate-600 font-medium leading-relaxed">
              {statusDetail}
            </p>
          </div>
        </div>

        {/* Right: Enable / Mute / Silence / Volume / Review Controls */}
        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 shrink-0">
          {needsEnableClick && (
            <button
              type="button"
              disabled={enabling}
              onClick={() => void handleEnableClick()}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#1768eb] hover:bg-[#0b235a] text-white text-xs font-black tracking-wide uppercase shadow-sm transition-colors disabled:opacity-60"
            >
              <Volume2 className="w-4 h-4 shrink-0" />
              <span>{enabling ? 'Activating…' : 'ENABLE NOTIFICATION SOUND'}</span>
            </button>
          )}

          {isArmedAndUnlocked && (
            <>
              <button
                type="button"
                onClick={onToggleMute}
                aria-pressed={muted}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-extrabold transition-colors ${
                  muted
                    ? 'bg-[#0b235a] hover:bg-[#1768eb] text-white border-[#0b235a]'
                    : 'bg-white hover:bg-slate-50 text-slate-800 border-slate-300'
                }`}
              >
                {muted ? (
                  <>
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>Unmute</span>
                  </>
                ) : (
                  <>
                    <VolumeX className="w-3.5 h-3.5 text-slate-600" />
                    <span>Mute</span>
                  </>
                )}
              </button>

              {pendingCount > 0 && !muted && (
                isSilenced ? (
                  <button
                    type="button"
                    onClick={onClearSilence}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-amber-300 bg-amber-100 hover:bg-amber-200 text-amber-950 text-xs font-extrabold transition-colors"
                  >
                    <BellRing className="w-3.5 h-3.5" />
                    <span>Resume Alert</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSilenceTemporarily(DEFAULT_SILENCE_DURATION_MS)}
                    title="Temporarily silences the alarm on this device for 2 minutes without approving or rejecting requests"
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold transition-colors"
                  >
                    <BellOff className="w-3.5 h-3.5 text-slate-600" />
                    <span>Silence 2m</span>
                  </button>
                )
              )}

              <button
                type="button"
                onClick={onPlayTestBeep}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-colors"
              >
                <Volume2 className="w-3.5 h-3.5 text-[#1768eb]" />
                <span>Test Beep</span>
              </button>

              <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700">
                <span>Vol</span>
                <input
                  type="range"
                  min={10}
                  max={100}
                  step={5}
                  value={Math.round(volume * 100)}
                  aria-label="Notification alert volume"
                  onChange={(e) => onVolumeChange(Number(e.target.value) / 100)}
                  className="w-16 sm:w-20 accent-[#1768eb] cursor-pointer"
                />
                <span className="tabular-nums text-[11px] text-slate-500 w-7 text-right">
                  {Math.round(volume * 100)}%
                </span>
              </label>
            </>
          )}

          {showJumpToPending && pendingCount > 0 && onJumpToPending && (
            <button
              type="button"
              onClick={onJumpToPending}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0b235a] hover:bg-[#1768eb] text-white text-xs font-extrabold transition-colors"
            >
              <span>Review Pending</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {lastError && (
        <div className="mt-2.5 pt-2.5 border-t border-amber-200/80 flex items-center gap-2 text-xs font-semibold text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>{lastError}</span>
        </div>
      )}
    </section>
  );
};
