import React from 'react';
import { ArrowRight, Bell, X } from 'lucide-react';
import { ForegroundToastItem } from '../../types';

interface ForegroundToastContainerProps {
  toasts: ForegroundToastItem[];
  onDismiss: (id: string) => void;
  onAction: (toast: ForegroundToastItem) => void;
}

export const ForegroundToastContainer: React.FC<ForegroundToastContainerProps> = ({
  toasts,
  onDismiss,
  onAction,
}) => {
  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-20 md:bottom-5 right-4 z-50 flex flex-col gap-2.5 max-w-sm w-[calc(100vw-32px)] no-print"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="bg-white border border-blue-200 rounded-2xl shadow-2xl p-4 flex items-start gap-3 animate-in fade-in slide-in-from-bottom-3"
        >
          <div className="w-9 h-9 rounded-xl bg-[#0b235a] text-yellow-400 flex items-center justify-center shrink-0">
            <Bell className="w-4 h-4" />
          </div>
          <div className="flex-1 min-w-0 space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <p className="font-extrabold text-xs sm:text-sm text-[#0b235a] leading-tight">
                {toast.title}
              </p>
              <button
                type="button"
                onClick={() => onDismiss(toast.id)}
                aria-label="Dismiss notification"
                className="text-slate-400 hover:text-slate-700 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 leading-snug">{toast.body}</p>
            <button
              type="button"
              onClick={() => onAction(toast)}
              className="inline-flex items-center gap-1 text-xs font-extrabold text-[#1768eb] hover:text-[#0b235a]"
            >
              <span>View Request</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};
