import React, { useRef, useState, useEffect, useCallback } from 'react';
import { Camera, RefreshCw, Check, X, AlertTriangle, Loader2 } from 'lucide-react';
import {
  CapturedPhotoAsset,
  MAX_PHOTO_DIMENSION,
  compressCanvasToPhotoAsset,
} from '../../services/photoService';

interface CameraCaptureModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCapture: (asset: CapturedPhotoAsset) => void;
}

export const CameraCaptureModal: React.FC<CameraCaptureModalProps> = ({
  isOpen,
  onClose,
  onCapture,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [capturedAsset, setCapturedAsset] = useState<CapturedPhotoAsset | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [retryCounter, setRetryCounter] = useState(0);

  const stopCamera = useCallback(() => {
    const activeStream = streamRef.current;
    if (activeStream) {
      activeStream.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setCapturedAsset(null);
      setCameraError(null);
      setCompressing(false);
      stopCamera();
      return;
    }

    let cancelled = false;

    const start = async () => {
      setCameraError(null);
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        setCameraError(
          'Live camera is unavailable in this browser context. Open the portal in HTTPS and grant camera permission to register.'
        );
        return;
      }

      try {
        const mediaStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 640 } },
          audio: false,
        });
        if (cancelled) {
          mediaStream.getTracks().forEach((track) => track.stop());
          return;
        }
        stopCamera();
        streamRef.current = mediaStream;
        if (videoRef.current) {
          videoRef.current.srcObject = mediaStream;
        }
      } catch (err: unknown) {
        if (cancelled) return;
        console.warn('Camera access error:', err);
        setCameraError(
          'Camera access was denied or no camera was detected. Allow camera permission in browser settings and retry.'
        );
      }
    };

    if (!capturedAsset) {
      void start();
    }

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [isOpen, capturedAsset, retryCounter, stopCamera]);

  const takeSnapshot = async () => {
    if (!videoRef.current || !canvasRef.current || compressing) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const srcW = video.videoWidth || 640;
    const srcH = video.videoHeight || 640;
    const scale = Math.min(1, MAX_PHOTO_DIMENSION / Math.max(srcW, srcH));
    canvas.width = Math.max(120, Math.round(srcW * scale));
    canvas.height = Math.max(120, Math.round(srcH * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    setCompressing(true);
    setCameraError(null);
    try {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const asset = await compressCanvasToPhotoAsset(canvas);
      setCapturedAsset(asset);
      stopCamera();
    } catch (err: unknown) {
      setCameraError(
        err instanceof Error
          ? err.message
          : 'Could not compress captured photo. Please retake in clearer lighting.'
      );
    } finally {
      setCompressing(false);
    }
  };

  const retake = () => {
    setCapturedAsset(null);
    setCameraError(null);
  };

  const confirmPhoto = () => {
    if (capturedAsset) {
      onCapture(capturedAsset);
      onClose();
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="bg-white rounded-2xl max-w-md w-full overflow-hidden shadow-2xl flex flex-col">
        {/* Header */}
        <div className="p-4 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Camera className="w-5 h-5 text-yellow-400" />
            <h3 className="font-bold text-base">Live Registration Photo</h3>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Viewport */}
        <div className="p-4 flex flex-col items-center">
          <div className="w-64 h-64 bg-slate-900 rounded-xl overflow-hidden relative border-2 border-slate-300 shadow-inner flex items-center justify-center">
            {cameraError ? (
              <div className="p-4 text-center text-xs text-rose-200 space-y-3">
                <AlertTriangle className="w-8 h-8 mx-auto text-rose-400" />
                <p>{cameraError}</p>
                <button
                  type="button"
                  onClick={() => setRetryCounter((n) => n + 1)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg text-xs"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Retry Camera</span>
                </button>
              </div>
            ) : capturedAsset ? (
              <img
                src={capturedAsset.dataUrl}
                alt="Captured Student"
                className="w-full h-full object-cover"
              />
            ) : (
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover"
              />
            )}
            <canvas ref={canvasRef} className="hidden" />
          </div>

          <p className="text-xs text-slate-500 mt-2 text-center">
            {capturedAsset
              ? `Compressed portrait ready (${Math.round(capturedAsset.imageSizeBytes / 1024)} KB • ${capturedAsset.width}×${capturedAsset.height})`
              : 'Look directly at the camera. A live verified photograph is mandatory.'}
          </p>
        </div>

        {/* Footer Actions */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
          {capturedAsset ? (
            <>
              <button
                type="button"
                onClick={retake}
                className="px-4 py-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-100 flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retake
              </button>
              <button
                type="button"
                onClick={confirmPhoto}
                className="px-4 py-2 bg-emerald-600 text-white rounded-lg text-xs font-semibold hover:bg-emerald-700 flex items-center gap-1.5 shadow-sm"
              >
                <Check className="w-3.5 h-3.5" />
                Use Photo
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  stopCamera();
                  onClose();
                }}
                className="px-4 py-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!!cameraError || compressing}
                onClick={() => void takeSnapshot()}
                className="px-5 py-2 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-blue-700 flex items-center gap-1.5 shadow-sm disabled:opacity-50"
              >
                {compressing ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Camera className="w-4 h-4" />
                )}
                <span>{compressing ? 'Compressing…' : 'Capture Photo'}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
