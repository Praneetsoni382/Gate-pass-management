import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import {
  Camera,
  CheckCircle2,
  LogOut,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  WifiOff,
  X,
  XCircle,
  Clock,
} from 'lucide-react';
import { UserAccount } from '../../types';
import { isBrowserOnline } from '../../firebase';
import { guardScanService, GuardVerificationOutcome } from '../../services/guardScanService';
import { DigitalGatePassView } from '../pass/DigitalGatePassView';
import { formatIST } from '../../utils/date';
import { formatUserErrorMessage } from '../../utils/errorMessage';

interface GuardDashboardShellProps {
  user: UserAccount;
  onLogout: () => void;
}

type GuardViewState = 'HOME' | 'SCANNING' | 'VERIFYING' | 'RESULT';

const QR_READER_ELEMENT_ID = 'guard-qr-reader';

function playResultFeedback(verified: boolean): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(verified ? [80] : [120, 60, 120]);
    }
  } catch {
    // Vibration not supported on all devices
  }
  try {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = verified ? 'sine' : 'sawtooth';
    osc.frequency.setValueAtTime(verified ? 880 : 220, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (verified ? 0.18 : 0.32));
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (verified ? 0.18 : 0.32));
    osc.onended = () => {
      void ctx.close().catch(() => {});
    };
  } catch {
    // Ignore audio context restrictions
  }
}

export const GuardDashboardShell: React.FC<GuardDashboardShellProps> = ({ user, onLogout }) => {
  const [viewState, setViewState] = useState<GuardViewState>('HOME');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<GuardVerificationOutcome | null>(null);
  const [cameraAttempt, setCameraAttempt] = useState(0);
  const [isOnline, setIsOnline] = useState<boolean>(() => isBrowserOnline());

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const processingRef = useRef(false);
  const mountedRef = useRef(true);

  const stopAndClearScanner = useCallback(async () => {
    const instance = scannerRef.current;
    scannerRef.current = null;
    if (!instance) return;
    try {
      if (instance.isScanning) {
        await instance.stop();
      }
    } catch {
      // Scanner already stopped
    }
    try {
      instance.clear();
    } catch {
      // Container already removed
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const handleNetworkChange = () => setIsOnline(isBrowserOnline());
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleNetworkChange);
      window.addEventListener('offline', handleNetworkChange);
    }
    return () => {
      mountedRef.current = false;
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleNetworkChange);
        window.removeEventListener('offline', handleNetworkChange);
      }
      void stopAndClearScanner();
    };
  }, [stopAndClearScanner]);

  useEffect(() => {
    if (viewState !== 'SCANNING') {
      return;
    }

    let cancelled = false;
    processingRef.current = false;
    setCameraError(null);

    const startCamera = async () => {
      await stopAndClearScanner();
      if (cancelled || !mountedRef.current) return;

      try {
        const scanner = new Html5Qrcode(QR_READER_ELEMENT_ID, {
          formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
          verbose: false,
        });
        scannerRef.current = scanner;

        await scanner.start(
          { facingMode: 'environment' },
          {
            fps: 10,
            qrbox: { width: 240, height: 240 },
          },
          (decodedText) => {
            if (processingRef.current || cancelled || !mountedRef.current) return;
            processingRef.current = true;
            setViewState('VERIFYING');

            void (async () => {
              await stopAndClearScanner();
              try {
                const res = await guardScanService.verifyAndRecordQrScan({
                  rawQrText: decodedText,
                  guardUid: user.uid,
                  guardName: user.displayName,
                });
                if (!mountedRef.current) return;
                playResultFeedback(res.result === 'VERIFIED');
                setOutcome(res);
                setViewState('RESULT');
              } catch (err: unknown) {
                if (!mountedRef.current) return;
                playResultFeedback(false);
                setOutcome({
                  result: 'REJECTED',
                  reason: formatUserErrorMessage(err, 'Verification failed. Do not allow.'),
                  requestId: 'INVALID_QR',
                });
                setViewState('RESULT');
              }
            })();
          },
          () => {
            // Ignore per-frame decode misses
          }
        );
      } catch (err: unknown) {
        if (cancelled || !mountedRef.current) return;
        const msg = err instanceof Error ? err.message : String(err || '');
        const lower = msg.toLowerCase();
        if (
          lower.includes('permission') ||
          lower.includes('notallowederror') ||
          lower.includes('denied')
        ) {
          setCameraError(
            'Camera permission was denied. Please allow camera access in your browser site settings and tap Retry Camera.'
          );
        } else if (lower.includes('notfounderror') || lower.includes('no camera')) {
          setCameraError(
            'No camera was detected on this device. Connect a camera or use a mobile phone with a rear camera.'
          );
        } else {
          setCameraError(
            'Could not start camera preview. Ensure no other app is using the camera and tap Retry Camera.'
          );
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      void stopAndClearScanner();
    };
  }, [viewState, cameraAttempt, stopAndClearScanner, user.uid, user.displayName]);

  const handleStartScanning = () => {
    setOutcome(null);
    setCameraError(null);
    setViewState('SCANNING');
  };

  const handleCancelScanning = async () => {
    await stopAndClearScanner();
    setViewState('HOME');
  };

  return (
    <div className="min-h-screen bg-[#f4f7fc] flex flex-col font-['Plus_Jakarta_Sans','Inter',sans-serif] selection:bg-blue-600 selection:text-white">
      {/* Compact Security Header */}
      <header className="bg-[#07266b] text-white shadow-md sticky top-0 z-20">
        <div className="max-w-xl mx-auto px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="bg-white rounded-xl p-1.5 shadow-sm shrink-0">
              <img
                src="/assets/sistec-logo.png"
                alt="SISTec Logo"
                className="h-8 w-auto object-contain"
                onError={(e) => {
                  (e.target as HTMLElement).style.display = 'none';
                }}
              />
            </div>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-black tracking-tight text-white truncate">
                SISTec Security Gate
              </h1>
              <p className="text-xs font-semibold text-blue-100/90 truncate">
                Guard: {user.displayName}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              void stopAndClearScanner().finally(onLogout);
            }}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl border border-white/30 hover:bg-white/10 text-white text-xs sm:text-sm font-extrabold transition-colors shrink-0"
          >
            <LogOut className="w-4 h-4" />
            <span>Logout</span>
          </button>
        </div>
      </header>

      {/* Main Mobile-First Workspace */}
      <main className="flex-1 w-full max-w-xl mx-auto px-4 py-6 flex flex-col justify-center space-y-4">
        {!isOnline && (
          <div
            role="alert"
            className="bg-amber-50 border-2 border-amber-300 text-amber-950 rounded-2xl p-4 flex items-start gap-3 shadow-sm"
          >
            <WifiOff className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm font-bold leading-snug">
              Offline — Live server verification is required before allowing campus exit. Cached passes are never authorized offline.
            </div>
          </div>
        )}

        {viewState === 'HOME' && (
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 sm:p-8 text-center space-y-6">
            <div className="w-20 h-20 rounded-full bg-blue-50 border-2 border-blue-200 text-[#1768eb] flex items-center justify-center mx-auto">
              <ShieldCheck className="w-10 h-10" />
            </div>

            <div className="space-y-2">
              <h2 className="text-2xl font-black text-[#0b235a]">
                Gate Pass QR Verification
              </h2>
              <p className="text-sm font-medium text-slate-600 max-w-sm mx-auto">
                Tap the button below and point your camera at the student&apos;s Digital Gate Pass QR code to verify exit authorization.
              </p>
            </div>

            <button
              type="button"
              disabled={!isOnline}
              onClick={handleStartScanning}
              className="w-full min-h-[56px] py-4 px-6 bg-gradient-to-r from-[#1768eb] to-[#2980ff] hover:from-[#1255c7] hover:to-[#1768eb] disabled:from-slate-400 disabled:to-slate-500 disabled:cursor-not-allowed text-white rounded-2xl font-black text-base sm:text-lg shadow-lg shadow-blue-600/25 flex items-center justify-center gap-3 transition-all active:scale-[0.99]"
            >
              <Camera className="w-6 h-6" />
              <span>{isOnline ? 'Scan QR Code' : 'Reconnect Network to Scan'}</span>
            </button>
          </div>
        )}

        {viewState === 'SCANNING' && (
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 bg-[#07266b] text-white flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Camera className="w-5 h-5 text-[#FFBE16]" />
                <span className="font-extrabold text-sm sm:text-base">
                  Align QR Code Inside Frame
                </span>
              </div>
              <button
                type="button"
                onClick={() => void handleCancelScanning()}
                className="min-h-[44px] min-w-[44px] px-3 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
              >
                <X className="w-4 h-4" />
                <span>Cancel</span>
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              {cameraError ? (
                <div className="bg-rose-50 border border-rose-200 rounded-2xl p-5 text-center space-y-4">
                  <ShieldAlert className="w-10 h-10 text-rose-600 mx-auto" />
                  <p className="text-sm font-bold text-rose-900">{cameraError}</p>
                  <div className="flex flex-col sm:flex-row gap-3">
                    <button
                      type="button"
                      onClick={() => setCameraAttempt((n) => n + 1)}
                      className="flex-1 min-h-[48px] py-3 px-4 bg-[#1768eb] hover:bg-[#1255c7] text-white rounded-xl font-extrabold text-sm inline-flex items-center justify-center gap-2"
                    >
                      <RefreshCw className="w-4 h-4" />
                      <span>Retry Camera</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCancelScanning()}
                      className="flex-1 min-h-[48px] py-3 px-4 border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 rounded-xl font-extrabold text-sm"
                    >
                      Back
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div
                    id={QR_READER_ELEMENT_ID}
                    className="w-full min-h-[280px] rounded-2xl overflow-hidden bg-slate-950 border border-slate-200"
                  />
                  <p className="text-xs text-center font-semibold text-slate-500">
                    Hold steady — verification runs automatically as soon as the QR code is detected.
                  </p>
                </>
              )}
            </div>
          </div>
        )}

        {viewState === 'VERIFYING' && (
          <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-8 text-center space-y-4">
            <div className="w-12 h-12 border-4 border-[#1768eb] border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-base font-black text-[#0b235a]">
              Verifying Gate Pass…
            </p>
            <p className="text-xs font-semibold text-slate-500">
              Checking pass signature and live server expiry window
            </p>
          </div>
        )}

        {viewState === 'RESULT' && outcome && (
          <div className="space-y-5">
            {outcome.result === 'VERIFIED' && outcome.pass ? (
              <>
                <div className="bg-emerald-600 text-white rounded-3xl p-5 sm:p-6 shadow-lg shadow-emerald-600/20 text-center space-y-2">
                  <div className="flex items-center justify-center gap-2.5">
                    <CheckCircle2 className="w-9 h-9 shrink-0" />
                    <span className="text-3xl font-black tracking-wide uppercase">
                      VERIFIED
                    </span>
                  </div>
                  <p className="text-sm font-bold text-emerald-50">
                    Active Gate Pass Authorized for Exit
                  </p>
                  {outcome.previousScanAt && (
                    <div className="inline-flex items-center gap-1.5 mt-1 px-3 py-1.5 rounded-xl bg-amber-400 text-[#041536] text-xs font-black">
                      <Clock className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Previously scanned at {formatIST(outcome.previousScanAt)}
                      </span>
                    </div>
                  )}
                </div>

                <DigitalGatePassView pass={outcome.pass} hidePrintButton={true} />

                <button
                  type="button"
                  onClick={handleStartScanning}
                  className="w-full min-h-[54px] py-3.5 px-6 bg-[#1768eb] hover:bg-[#1255c7] text-white rounded-2xl font-black text-base shadow-md flex items-center justify-center gap-2.5 transition-colors"
                >
                  <Camera className="w-5 h-5" />
                  <span>Scan Another</span>
                </button>
              </>
            ) : (
              <div className="bg-white rounded-3xl border-2 border-rose-500 shadow-lg overflow-hidden">
                <div className="bg-rose-600 text-white p-6 text-center space-y-2">
                  <XCircle className="w-12 h-12 mx-auto" />
                  <h2 className="text-2xl sm:text-3xl font-black uppercase tracking-wide">
                    REJECTED, DO NOT ALLOW
                  </h2>
                </div>

                <div className="p-6 text-center space-y-5">
                  <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4">
                    <p className="text-xs font-extrabold uppercase tracking-wider text-rose-500 mb-1">
                      Verification Failure Reason
                    </p>
                    <p className="text-base sm:text-lg font-black text-rose-900">
                      {outcome.reason}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleStartScanning}
                    className="w-full min-h-[54px] py-3.5 px-6 bg-rose-600 hover:bg-rose-700 text-white rounded-2xl font-black text-base shadow-md flex items-center justify-center gap-2.5 transition-colors"
                  >
                    <Camera className="w-5 h-5" />
                    <span>Scan Again</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
};
