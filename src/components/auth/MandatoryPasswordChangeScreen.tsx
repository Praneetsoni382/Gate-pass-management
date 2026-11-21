import React, { useState } from 'react';
import { Lock, AlertCircle, ShieldAlert, ArrowRight, LogOut } from 'lucide-react';
import { UserAccount, changePasswordSchema } from '../../types';
import { authService } from '../../services/authService';
import { formatUserErrorMessage } from '../../utils/errorMessage';

interface MandatoryPasswordChangeScreenProps {
  currentUser: UserAccount;
  onPasswordChanged: () => void;
  onLogout: () => Promise<void>;
}

export const MandatoryPasswordChangeScreen: React.FC<MandatoryPasswordChangeScreenProps> = ({
  currentUser,
  onPasswordChanged,
  onLogout,
}) => {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [needsReauth, setNeedsReauth] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsed = changePasswordSchema.safeParse({ newPassword, confirmPassword });
    if (!parsed.success) {
      setError(parsed.error.errors[0]?.message || 'Invalid password.');
      return;
    }

    if (needsReauth && !currentPassword) {
      setError('Please enter your temporary/current password to verify your session.');
      return;
    }

    setSaving(true);
    try {
      await authService.changePassword(
        currentUser.uid,
        newPassword,
        needsReauth ? currentPassword : undefined
      );
      onPasswordChanged();
    } catch (err: unknown) {
      const msg = formatUserErrorMessage(err, 'Failed to update institutional password.');
      if (msg === 'REAUTH_REQUIRED') {
        setNeedsReauth(true);
        setError(
          'Your login session needs recent verification. Enter your temporary password below and submit again.'
        );
      } else {
        setError(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-[#0f2050] to-slate-900 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-md w-full overflow-hidden shadow-2xl">
        <div className="bg-slate-900 text-white p-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-400/20 text-amber-400 flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-lg leading-tight">Mandatory Password Update</h2>
              <p className="text-xs text-slate-300 mt-0.5">
                {currentUser.role === 'TG' ? 'Teacher Guardian' : 'Student'} First-Login Security Gate
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void onLogout().catch(() => {})}
            className="text-xs text-slate-300 hover:text-white flex items-center gap-1 px-2.5 py-1.5 rounded-lg hover:bg-slate-800"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 text-xs">
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
            <div>
              <strong className="block font-bold">Action Required for {currentUser.loginId}</strong>
              You signed in with a temporary HOD-issued password. Set a new permanent password for your institutional account before accessing the portal.
            </div>
          </div>

          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl flex items-start gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-500" />
              <span>{error}</span>
            </div>
          )}

          {needsReauth && (
            <div>
              <label className="block text-slate-700 font-bold mb-1">
                Current / Temporary Password
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter your temporary password"
                className="w-full p-2.5 border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-blue-500 text-sm"
              />
            </div>
          )}

          <div>
            <label className="block text-slate-700 font-bold mb-1">New Permanent Password</label>
            <input
              type="password"
              required
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Min 8 chars (uppercase, digit, symbol)"
              className="w-full p-2.5 border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-blue-500 text-sm"
            />
          </div>

          <div>
            <label className="block text-slate-700 font-bold mb-1">Confirm Permanent Password</label>
            <input
              type="password"
              required
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter permanent password"
              className="w-full p-2.5 border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-blue-500 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full py-3 bg-blue-700 hover:bg-blue-800 text-white font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 disabled:opacity-50 text-sm"
          >
            <span>{saving ? 'Updating Password…' : 'Update Password & Continue'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};
