import { useState } from 'react';
import { Eye, EyeOff, LogIn, Shield, AlertCircle, ChevronDown, ChevronUp } from 'lucide-react';
import { authService } from '../services/authService';
import { UserAccount } from '../types';

interface LoginPageProps {
  onLoginSuccess: (user: UserAccount) => void;
}

const DEV_MODE = import.meta.env.DEV || import.meta.env.VITE_DEV_MODE === 'true';

const TEST_CREDENTIALS = [
  { label: 'Test Student', loginId: 'abc527@sistec.com', password: 'TestPass@2025', role: 'STUDENT', color: 'text-emerald-700' },
  { label: 'Test TG',      loginId: 'rajesh101@tg.com', password: 'TestPass@2025', role: 'TG',      color: 'text-blue-700'    },
  { label: 'Test HOD',     loginId: 'hod@sistec.com',   password: 'TestPass@2025', role: 'HOD',     color: 'text-purple-700'  },
];

export function LoginPage({ onLoginSuccess }: LoginPageProps) {
  const [loginId, setLoginId]       = useState('');
  const [password, setPassword]     = useState('');
  const [showPwd, setShowPwd]       = useState(false);
  const [loading, setLoading]       = useState(false);
  const [error, setError]           = useState<string | null>(null);
  const [devOpen, setDevOpen]       = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!loginId.trim()) { setError('Please enter your institutional login ID.'); return; }
    if (!password)        { setError('Please enter your password.'); return; }

    setLoading(true);
    // Small async tick so the UI renders the loading state
    await new Promise((r) => setTimeout(r, 300));

    const result = authService.login(loginId, password);
    setLoading(false);

    if (result.success && result.user) {
      onLoginSuccess(result.user);
    } else {
      setError(result.error || 'Login failed. Please try again.');
    }
  };

  const fillCredentials = (cred: { loginId: string; password: string }) => {
    setLoginId(cred.loginId);
    setPassword(cred.password);
    setError(null);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-[#0f2050] to-slate-900 flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-6">

        {/* College Header */}
        <div className="text-center space-y-3">
          <div className="flex justify-center">
            <div className="bg-white p-2 rounded-2xl shadow-xl">
              <img
                src="/assets/sistec-logo.png"
                alt="SISTec Logo"
                className="h-20 w-auto"
                onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
              />
            </div>
          </div>
          <div>
            <h1 className="text-2xl font-black text-white tracking-tight">SISTec</h1>
            <p className="text-yellow-400 font-bold text-sm uppercase tracking-widest">
              Digital Gate Pass System
            </p>
            <p className="text-slate-400 text-xs mt-1">
              Sagar Institute of Science &amp; Technology, Bhopal
            </p>
          </div>
        </div>

        {/* Login Card */}
        <div className="bg-white rounded-3xl shadow-2xl p-8 space-y-5">
          <div>
            <h2 className="text-lg font-black text-slate-900">Institutional Login</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Sign in with your SISTec-issued login ID and password.
            </p>
          </div>

          {/* Error Banner */}
          {error && (
            <div className="flex items-start gap-3 bg-rose-50 border border-rose-200 rounded-xl p-3 text-rose-800 text-xs">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-500" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            {/* Login ID */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                Institutional Login ID
              </label>
              <input
                type="text"
                autoComplete="username"
                value={loginId}
                onChange={(e) => { setLoginId(e.target.value); setError(null); }}
                placeholder="e.g. abc527@sistec.com"
                className="w-full px-4 py-3 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
              />
            </div>

            {/* Password */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                Password
              </label>
              <div className="relative">
                <input
                  type={showPwd ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); setError(null); }}
                  placeholder="Enter your password"
                  className="w-full px-4 py-3 pr-12 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPwd(!showPwd)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 transition-colors"
                  tabIndex={-1}
                >
                  {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* Submit */}
            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 text-white rounded-xl font-bold text-sm shadow-md transition-all flex items-center justify-center gap-2"
            >
              {loading ? (
                <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
                </svg>
              ) : (
                <LogIn className="w-4 h-4" />
              )}
              <span>{loading ? 'Signing in…' : 'Sign In'}</span>
            </button>
          </form>

          {/* Account Recovery */}
          <p className="text-center text-xs text-slate-400">
            Forgot your password?{' '}
            <span className="text-blue-600 font-semibold cursor-default">
              Contact HOD for account recovery.
            </span>
          </p>
        </div>

        {/* Dev Mode Test Credentials Panel */}
        {DEV_MODE && (
          <div className="bg-slate-800/80 backdrop-blur rounded-2xl border border-slate-700 overflow-hidden">
            <button
              onClick={() => setDevOpen(!devOpen)}
              className="w-full flex items-center justify-between px-4 py-3 text-xs font-bold text-yellow-400 hover:text-yellow-300 transition-colors"
            >
              <span className="flex items-center gap-2">
                <Shield className="w-3.5 h-3.5" />
                DEV MODE — Test Credentials
              </span>
              {devOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>

            {devOpen && (
              <div className="px-4 pb-4 space-y-2 border-t border-slate-700">
                <p className="text-[11px] text-slate-400 pt-3 pb-1">
                  Click <strong>Fill</strong> to populate the form, then press <strong>Sign In</strong>.
                </p>
                {TEST_CREDENTIALS.map((cred) => (
                  <div
                    key={cred.role}
                    className="flex items-center justify-between bg-slate-900/60 rounded-xl px-3 py-2.5"
                  >
                    <div>
                      <p className={`text-xs font-bold ${cred.color}`}>{cred.label}</p>
                      <p className="text-[11px] text-slate-400 font-mono">{cred.loginId}</p>
                      <p className="text-[11px] text-slate-500">Pass: {cred.password}</p>
                    </div>
                    <button
                      onClick={() => fillCredentials(cred)}
                      className="px-3 py-1.5 bg-slate-700 hover:bg-slate-600 text-white rounded-lg text-xs font-bold transition-all"
                    >
                      Fill
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Footer */}
        <p className="text-center text-[11px] text-slate-500 pb-4">
          Empowering Minds… Enriching Futures…
        </p>
      </div>
    </div>
  );
}

