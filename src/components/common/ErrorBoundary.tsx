import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { formatUserErrorMessage } from '../../utils/errorMessage';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: formatUserErrorMessage(
        error,
        'An unexpected application error occurred.'
      ),
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('[App ErrorBoundary]', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-100 flex items-center justify-center p-6">
          <div className="bg-white rounded-2xl border border-rose-200 shadow-xl max-w-md w-full p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-center mx-auto">
              <AlertTriangle className="w-6 h-6 text-rose-600" />
            </div>
            <div className="space-y-1.5">
              <h1 className="text-lg font-extrabold text-[#0b235a]">
                Something Went Wrong
              </h1>
              <p className="text-xs text-slate-600 leading-relaxed">
                The portal encountered an unexpected interface error. Your database records remain safe.
              </p>
              {this.state.errorMessage && (
                <p className="text-[11px] font-mono text-rose-700 bg-rose-50 border border-rose-100 rounded-lg p-2 break-words">
                  {this.state.errorMessage.slice(0, 220)}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#1768eb] hover:bg-[#1255c7] text-white rounded-xl text-xs font-extrabold shadow-sm transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Reload Portal</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
