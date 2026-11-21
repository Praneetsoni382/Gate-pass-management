import React, { useEffect, useState } from 'react';
import { verifyPasswordResetCode } from 'firebase/auth';
import {
  KeyRound,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
  ShieldCheck,
} from 'lucide-react';
import { auth } from '../../firebase';
import { authService, BackendConfigurationError } from '../../services/authService';
import { changePasswordSchema } from '../../types';
import { formatUserErrorMessage } from '../../utils/errorMessage';

interface ResetPasswordScreenProps {
  oobCode: string;
  onBackToLogin: () => void;
}

export const ResetPasswordScreen: React.FC<ResetPasswordScreenProps> = ({
  oobCode,
  onBackToLogin,
}) => {
  const [verifying, setVerifying] = useState(true);
  const [verifiedLoginId, setVerifiedLoginId] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [resetDone, setResetDone] = useState(false);

  useEffect(() => {
    let active = true;
    setVerifying(true);
    setVerifyError(null);

    verifyPasswordResetCode(auth, oobCode)
      .then((email) => {
        if (!active) return;
        setVerifiedLoginId(email.toLowerCase());
      })
      .catch(() => {
        if (!active) return;
        setVerifyError(
          'This password reset link is invalid, malformed, or has expired. Request a new password reset from the login screen.'
        );
      })
      .finally(() => {
        if (active) setVerifying(false);
      });

    return () => {
      active = false;
    };
  }, [oobCode]);

  const rules = [
    { label: 'At least 8 characters', ok: newPassword.length >= 8 },
    { label: 'One uppercase letter (A-Z)', ok: /[A-Z]/.test(newPassword) },
    { label: 'One numeric digit (0-9)', ok: /[0-9]/.test(newPassword) },
    { label: 'One special character (!@#$…)', ok: /[^A-Za-z0-9]/.test(newPassword) },
    {
      label: 'Passwords match',
      ok: Boolean(newPassword) && newPassword === confirmPassword,
    },
  ];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    const parsed = changePasswordSchema.safeParse({ newPassword, confirmPassword });
    if (!parsed.success) {
      setSubmitError(parsed.error.errors[0]?.message || 'Password does not meet security requirements.');
      return;
    }

    setSubmitting(true);
    try {
      await authService.confirmInstitutionalPasswordReset({
        oobCode,
        newPassword,
        confirmPassword,
      });
      setResetDone(true);
    } catch (err: unknown) {
      if (err instanceof BackendConfigurationError) {
        setSubmitError(err.message);
      } else {
        setSubmitError(formatUserErrorMessage(err, 'Failed to reset password.'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-[#0f2050] to-slate-900 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-md w-full overflow-hidden shadow-2xl p-8 space-y-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2.5 rounded-xl bg-blue-50 text-blue-700">
              <KeyRound className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-black text-slate-900">Set New Institutional Password</h2>
              <p className="text-[11px] text-slate-500">SISTec Digital Gate Pass</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onBackToLogin}
            className="text-xs font-semibold text-slate-500 hover:text-slate-800 flex items-center gap-1"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Login</span>
          </button>
        </div>

        {verifying && (
          <div className="py-8 text-center space-y-3">
            <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-xs text-slate-500 font-semibold">Validating password reset token…</p>
          </div>
        )}

        {!verifying && verifyError && (
          <div className="space-y-4">
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-rose-800 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{verifyError}</span>
            </div>
            <button
              type="button"
              onClick={onBackToLogin}
              className="w-full py-3 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-sm font-bold"
            >
              Return to Institutional Login
            </button>
          </div>
        )}

        {!verifying && !verifyError && resetDone && (
          <div className="space-y-4">
            <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-emerald-900 text-xs flex items-start gap-2.5">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-bold text-sm">Password Updated Successfully</div>
                <p>
                  Your password for <span className="font-mono font-bold">{verifiedLoginId}</span> has been updated and prior sessions were revoked.
                </p>
                <p className="text-emerald-800">
                  Always sign in with <strong className="font-mono">{verifiedLoginId}</strong> — never your personal recovery email.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onBackToLogin}
              className="w-full py-3 bg-blue-700 hover:bg-blue-800 text-white rounded-xl text-sm font-bold shadow-md"
            >
              Return to Institutional Login
            </button>
          </div>
        )}

        {!verifying && !verifyError && !resetDone && verifiedLoginId && (
          <>
            <div className="p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-950 space-y-1">
              <div className="text-[10px] uppercase font-bold text-blue-700 tracking-wider">
                Verified Institutional Login ID
              </div>
              <div className="font-mono font-bold text-sm">{verifiedLoginId}</div>
              <p className="text-[11px] text-slate-600">
                Your profile and verified recovery email remain unchanged. Sign in with this institutional ID after updating your password.
              </p>
            </div>

            {submitError && (
              <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{submitError}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4 text-xs">
              <div className="space-y-1">
                <label className="block text-slate-700 font-bold uppercase tracking-wider">
                  New Password
                </label>
                <div className="relative">
                  <input
                    type={showNew ? 'text' : 'password'}
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Create a strong password"
                    className="w-full px-3.5 py-2.5 pr-10 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowNew(!showNew)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-slate-700 font-bold uppercase tracking-wider">
                  Confirm New Password
                </label>
                <div className="relative">
                  <input
                    type={showConfirm ? 'text' : 'password'}
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter new password"
                    className="w-full px-3.5 py-2.5 pr-10 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowConfirm(!showConfirm)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-1.5">
                {rules.map((r) => (
                  <div
                    key={r.label}
                    className={`flex items-center gap-2 text-[11px] font-medium ${
                      r.ok ? 'text-emerald-700' : 'text-slate-500'
                    }`}
                  >
                    <ShieldCheck
                      className={`w-3.5 h-3.5 ${r.ok ? 'text-emerald-600' : 'text-slate-300'}`}
                    />
                    <span>{r.label}</span>
                  </div>
                ))}
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3 bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 text-white rounded-xl font-bold text-sm shadow-md transition-all"
              >
                {submitting ? 'Updating Password…' : 'Update Password & Revoke Old Sessions'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
};
