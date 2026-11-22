import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Link2,
  Mail,
  Save,
  Send,
  ShieldCheck,
  User,
  X,
} from 'lucide-react';
import { UserAccount } from '../../types';
import { authService, BackendConfigurationError } from '../../services/authService';
import { formatUserErrorMessage } from '../../utils/errorMessage';

interface HodProfileEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: UserAccount;
  initialVerificationUrl?: string | null;
  initialNewEmail?: string | null;
  onNameUpdated: (newDisplayName: string) => void;
  onEmailUpdated: (result: { newEmail: string; requiresRelogin: boolean }) => void;
}

export const HodProfileEditModal: React.FC<HodProfileEditModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  initialVerificationUrl = null,
  initialNewEmail = null,
  onNameUpdated,
  onEmailUpdated,
}) => {
  const [displayName, setDisplayName] = useState(currentUser.displayName || '');
  const [nameSaving, setNameSaving] = useState(false);
  const [nameSuccess, setNameSuccess] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);

  const [newEmail, setNewEmail] = useState(initialNewEmail || '');
  const [verificationUrl, setVerificationUrl] = useState(initialVerificationUrl || '');
  const [emailSending, setEmailSending] = useState(false);
  const [emailConfirming, setEmailConfirming] = useState(false);
  const [verificationSentTo, setVerificationSentTo] = useState<string | null>(null);
  const [emailSuccess, setEmailSuccess] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);

  const autoConfirmedUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setDisplayName(currentUser.displayName || '');
    setNameSuccess(null);
    setNameError(null);
    setEmailError(null);
    setEmailSuccess(null);
    if (initialNewEmail) {
      setNewEmail(initialNewEmail);
    }
    if (initialVerificationUrl) {
      setVerificationUrl(initialVerificationUrl);
    }
  }, [isOpen, currentUser.displayName, initialNewEmail, initialVerificationUrl]);

  useEffect(() => {
    if (!isOpen || !initialVerificationUrl || currentUser.role !== 'HOD') return;
    if (autoConfirmedUrlRef.current === initialVerificationUrl) return;

    const parsed = authService.extractHodEmailVerificationToken(initialVerificationUrl);
    const resolvedNewEmail = (initialNewEmail || parsed?.newEmail || newEmail).trim().toLowerCase();
    if (!parsed || !resolvedNewEmail) return;

    autoConfirmedUrlRef.current = initialVerificationUrl;
    setNewEmail(resolvedNewEmail);
    setVerificationUrl(initialVerificationUrl);
    setEmailConfirming(true);
    setEmailError(null);

    authService
      .confirmHodEmailChange({
        newEmail: resolvedNewEmail,
        verificationUrl: initialVerificationUrl,
        uid: currentUser.uid,
      })
      .then((res) => {
        setEmailSuccess(
          `Verified! HOD login email updated to ${res.newEmail} while preserving your HOD UID.`
        );
        onEmailUpdated({ newEmail: res.newEmail, requiresRelogin: res.requiresRelogin });
      })
      .catch((err: unknown) => {
        setEmailError(
          formatUserErrorMessage(
            err,
            'Could not confirm the email verification link. Please request a fresh verification link.'
          )
        );
      })
      .finally(() => {
        setEmailConfirming(false);
      });
  }, [
    isOpen,
    initialVerificationUrl,
    initialNewEmail,
    currentUser.role,
    currentUser.uid,
    newEmail,
    onEmailUpdated,
  ]);

  if (!isOpen || currentUser.role !== 'HOD') return null;

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    setNameError(null);
    setNameSuccess(null);

    const cleaned = displayName.trim();
    if (cleaned.length < 2 || cleaned.length > 100) {
      setNameError('Display name must be between 2 and 100 characters.');
      return;
    }

    setNameSaving(true);
    try {
      const updated = await authService.updateHodDisplayName(currentUser.uid, cleaned);
      setNameSuccess('HOD display name updated across dashboard and audit records.');
      onNameUpdated(updated.displayName);
    } catch (err: unknown) {
      setNameError(formatUserErrorMessage(err, 'Failed to update HOD display name.'));
    } finally {
      setNameSaving(false);
    }
  };

  const handleSendVerification = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailError(null);
    setEmailSuccess(null);
    setVerificationSentTo(null);

    const cleaned = newEmail.trim().toLowerCase();
    if (!cleaned || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
      setEmailError('Enter a valid new email address for the HOD account.');
      return;
    }
    if (/@(sistec|tg)\.com$/i.test(cleaned)) {
      setEmailError(
        'Student (@sistec.com) and TG (@tg.com) IDs cannot be used as the HOD login email.'
      );
      return;
    }
    if (cleaned === currentUser.loginId.trim().toLowerCase()) {
      setEmailError('The entered email is already your active HOD login email.');
      return;
    }

    setEmailSending(true);
    try {
      const res = await authService.sendHodEmailVerification(cleaned);
      setVerificationSentTo(res.sentTo);
      setEmailSuccess(
        `Verification link sent to ${res.sentTo}. Your current email (${currentUser.loginId}) remains active until you complete verification.`
      );
    } catch (err: unknown) {
      if (err instanceof BackendConfigurationError) {
        setEmailError(
          `${err.message}${
            err.missingConfig.length > 0 ? ` Missing: ${err.missingConfig.join(', ')}.` : ''
          }`
        );
      } else {
        setEmailError(formatUserErrorMessage(err, 'Could not send verification email.'));
      }
    } finally {
      setEmailSending(false);
    }
  };

  const handleConfirmEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setEmailError(null);
    setEmailSuccess(null);

    const cleanedEmail = newEmail.trim().toLowerCase();
    const cleanedUrl = verificationUrl.trim();
    if (!cleanedEmail) {
      setEmailError('Enter the new email address that received the verification link.');
      return;
    }
    if (!cleanedUrl) {
      setEmailError('Open the verification button in your email or paste the verification URL below.');
      return;
    }

    setEmailConfirming(true);
    try {
      const res = await authService.confirmHodEmailChange({
        newEmail: cleanedEmail,
        verificationUrl: cleanedUrl,
        uid: currentUser.uid,
      });
      setEmailSuccess(
        `Verified! HOD login email updated to ${res.newEmail} while preserving your HOD UID.`
      );
      onEmailUpdated({ newEmail: res.newEmail, requiresRelogin: res.requiresRelogin });
    } catch (err: unknown) {
      if (err instanceof BackendConfigurationError) {
        setEmailError(err.message);
      } else {
        setEmailError(
          formatUserErrorMessage(err, 'Failed to verify and update HOD login email.')
        );
      }
    } finally {
      setEmailConfirming(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl max-w-xl w-full overflow-hidden shadow-2xl border border-slate-200 my-6">
        {/* Header */}
        <div className="bg-gradient-to-r from-[#07266b] to-[#0b235a] text-white px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center">
              <ShieldCheck className="w-5 h-5 text-[#FFBE16]" />
            </div>
            <div>
              <h3 className="font-black text-base tracking-tight">HOD Profile Settings</h3>
              <p className="text-xs text-blue-100/90 font-medium">
                Strictly restricted to the authoritative HOD account
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close HOD profile editor"
            className="p-1.5 rounded-lg text-blue-100/80 hover:text-white hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-6 text-sm max-h-[82vh] overflow-y-auto">
          {/* Preserved Authority Identity Banner */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <span className="font-bold text-slate-500 uppercase tracking-wide block text-[10px]">
                Preserved HOD Authority UID
              </span>
              <code className="font-mono font-bold text-[#0b235a] break-all">{currentUser.uid}</code>
            </div>
            <span className="px-2.5 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 font-extrabold">
              Same UID &amp; Full Authority Preserved
            </span>
          </div>

          {/* Password Policy Notice */}
          <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 flex items-start gap-2.5 text-xs text-blue-950">
            <KeyRound className="w-4 h-4 text-[#1768eb] shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <strong className="font-extrabold">Name &amp; Email Only:</strong> Password changes are
              intentionally excluded here. To change your HOD password, sign out and use{' '}
              <strong className="font-extrabold">Forgot Password?</strong> on the login screen with
              your active HOD email.
            </p>
          </div>

          {/* Section 1: Display Name */}
          <form
            onSubmit={handleSaveName}
            className="p-4 rounded-2xl border border-slate-200 bg-white space-y-3"
          >
            <div className="flex items-center gap-2">
              <User className="w-4 h-4 text-[#1768eb]" />
              <h4 className="font-extrabold text-[#0b235a]">1. Update HOD Display Name</h4>
            </div>

            {nameError && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{nameError}</span>
              </div>
            )}

            {nameSuccess && (
              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                <span>{nameSuccess}</span>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                type="text"
                required
                minLength={2}
                maxLength={100}
                value={displayName}
                onChange={(e) => {
                  setDisplayName(e.target.value);
                  setNameError(null);
                  setNameSuccess(null);
                }}
                placeholder="Dr. Vivek Sharma (HOD)"
                className="flex-1 px-3.5 py-2.5 border border-slate-300 rounded-xl text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1768eb]"
              />
              <button
                type="submit"
                disabled={nameSaving || displayName.trim() === currentUser.displayName.trim()}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#0b235a] hover:bg-[#1768eb] disabled:opacity-50 text-white rounded-xl text-xs font-extrabold transition-colors shrink-0"
              >
                <Save className="w-4 h-4" />
                <span>{nameSaving ? 'Saving…' : 'Save Name'}</span>
              </button>
            </div>
          </form>

          {/* Section 2: Verified Email Change */}
          <div className="p-4 rounded-2xl border border-slate-200 bg-white space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Mail className="w-4 h-4 text-[#1768eb]" />
                <h4 className="font-extrabold text-[#0b235a]">2. Change HOD Login Email</h4>
              </div>
              <span className="text-[11px] font-mono font-bold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-lg">
                Active: {currentUser.loginId}
              </span>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed">
              Your current email continues working normally until you verify the new email via the
              verification link. Once verified, the new email is bound to your preserved UID and the
              old email permanently loses all HOD privileges.
            </p>

            {emailError && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                <span>{emailError}</span>
              </div>
            )}

            {emailSuccess && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                <span>{emailSuccess}</span>
              </div>
            )}

            <form onSubmit={handleSendVerification} className="space-y-2.5">
              <label className="block text-xs font-bold text-slate-700">
                New HOD Login Email Address
              </label>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => {
                    setNewEmail(e.target.value);
                    setEmailError(null);
                  }}
                  placeholder="new.hod.email@gmail.com"
                  className="flex-1 px-3.5 py-2.5 border border-slate-300 rounded-xl text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1768eb]"
                />
                <button
                  type="submit"
                  disabled={emailSending || emailConfirming || !newEmail.trim()}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#1768eb] hover:bg-[#1255c7] disabled:opacity-50 text-white rounded-xl text-xs font-extrabold transition-colors shrink-0"
                >
                  <Send className="w-4 h-4" />
                  <span>{emailSending ? 'Sending Link…' : 'Send Verification Link'}</span>
                </button>
              </div>
            </form>

            {(verificationSentTo || verificationUrl || initialVerificationUrl) && (
              <form
                onSubmit={handleConfirmEmailChange}
                className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5"
              >
                <div className="flex items-center gap-1.5 text-xs font-extrabold text-[#0b235a]">
                  <Link2 className="w-4 h-4 text-[#1768eb]" />
                  <span>Complete Email Verification</span>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">
                  Click the verification button sent to{' '}
                  <strong>{verificationSentTo || newEmail || 'your new inbox'}</strong>, or enter the
                  verification URL below if it opened in another window:
                </p>
                <input
                  type="url"
                  value={verificationUrl}
                  onChange={(e) => {
                    setVerificationUrl(e.target.value);
                    setEmailError(null);
                  }}
                  placeholder="https://..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-mono bg-white text-slate-900"
                />
                <button
                  type="submit"
                  disabled={emailConfirming || !verificationUrl.trim()}
                  className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-extrabold transition-colors"
                >
                  {emailConfirming
                    ? 'Verifying & Updating HOD Email…'
                    : 'Verify & Activate New Email'}
                </button>
              </form>
            )}
          </div>
        </div>

        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-extrabold text-slate-700"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
