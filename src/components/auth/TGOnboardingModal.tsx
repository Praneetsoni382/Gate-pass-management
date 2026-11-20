import React, { useState, useEffect, useRef } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  LogOut,
  Mail,
  Send,
  ShieldCheck,
  Lock,
  Link2,
  Copy,
} from 'lucide-react';
import {
  UserAccount,
  TGProfile,
  tgProfileSchema,
  recoveryEmailSchema,
} from '../../types';
import { authService } from '../../services/authService';

interface TGOnboardingModalProps {
  isOpen: boolean;
  currentUser: UserAccount;
  existingProfile?: TGProfile | null;
  initialVerificationUrl?: string | null;
  initialVerificationEmail?: string | null;
  onComplete: () => void;
  onLogout: () => Promise<void>;
}

export const TGOnboardingModal: React.FC<TGOnboardingModalProps> = ({
  isOpen,
  currentUser,
  existingProfile,
  initialVerificationUrl,
  initialVerificationEmail,
  onComplete,
  onLogout,
}) => {
  const [fullName, setFullName] = useState(
    existingProfile?.fullName || currentUser.displayName || ''
  );
  const [contactNumber, setContactNumber] = useState(
    existingProfile?.contactNumber || ''
  );
  const [recoveryEmail, setRecoveryEmail] = useState(initialVerificationEmail || '');
  const [verificationUrlInput, setVerificationUrlInput] = useState(initialVerificationUrl || '');
  const [linkSentInfo, setLinkSentInfo] = useState<{
    sentTo: string;
    redirectOrigin: string;
    usedFallbackAuthDomain: boolean;
    previewHost: string;
  } | null>(null);
  const [sendingLink, setSendingLink] = useState(false);
  const [verifyingLink, setVerifyingLink] = useState(false);
  const [verifiedRecoveryEmail, setVerifiedRecoveryEmail] = useState<string | null>(null);
  const [copiedHost, setCopiedHost] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  const autoVerifiedUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setFullName(existingProfile?.fullName || currentUser.displayName || '');
    setContactNumber(existingProfile?.contactNumber || '');
    setError(null);
  }, [isOpen, currentUser.uid, currentUser.displayName, existingProfile]);

  // Auto-complete Firebase Email Link verification when opened via AI Studio redirect URL
  useEffect(() => {
    if (!isOpen || !initialVerificationUrl) return;
    if (autoVerifiedUrlRef.current === initialVerificationUrl) return;

    const cleanEmail = (initialVerificationEmail || '').trim().toLowerCase();
    if (cleanEmail) {
      setRecoveryEmail(cleanEmail);
    }
    setVerificationUrlInput(initialVerificationUrl);

    if (!cleanEmail) {
      setInfoNotice(
        'Verification link detected from URL. Enter your personal recovery email below and click "Verify Email Link".'
      );
      return;
    }

    const parsedEmail = recoveryEmailSchema.safeParse(cleanEmail);
    if (!parsedEmail.success) {
      setError(parsedEmail.error.errors[0]?.message || 'Invalid personal recovery email in redirect link.');
      return;
    }

    autoVerifiedUrlRef.current = initialVerificationUrl;
    setVerifyingLink(true);
    setError(null);
    authService
      .completeRecoveryEmailLinkVerification(parsedEmail.data, initialVerificationUrl, currentUser.uid)
      .then((res) => {
        setVerifiedRecoveryEmail(res.verifiedEmail);
        setInfoNotice(
          `Personal recovery email (${res.verifiedEmail}) verified! Confirm your faculty details below to complete onboarding.`
        );
      })
      .catch((err: unknown) => {
        setError(
          err instanceof Error
            ? err.message
            : 'Could not verify the email link from the redirect URL.'
        );
      })
      .finally(() => {
        setVerifyingLink(false);
      });
  }, [isOpen, initialVerificationUrl, initialVerificationEmail, currentUser.uid]);

  if (!isOpen || currentUser.profileCompleted) return null;

  const normalizedRecoveryEmail = recoveryEmail.trim().toLowerCase();
  const isEmailVerified =
    Boolean(verifiedRecoveryEmail) && verifiedRecoveryEmail === normalizedRecoveryEmail;

  const handleSendVerificationLink = async () => {
    setError(null);
    setInfoNotice(null);

    const parsedEmail = recoveryEmailSchema.safeParse(recoveryEmail);
    if (!parsedEmail.success) {
      setError(parsedEmail.error.errors[0]?.message || 'Enter a valid personal recovery email.');
      return;
    }

    setSendingLink(true);
    try {
      const res = await authService.sendRecoveryEmailVerificationLink(
        parsedEmail.data,
        currentUser.uid
      );
      setVerifiedRecoveryEmail(null);
      setLinkSentInfo({
        sentTo: parsedEmail.data,
        redirectOrigin: res.redirectOrigin,
        usedFallbackAuthDomain: res.usedFallbackAuthDomain,
        previewHost: res.previewHost,
      });
      setInfoNotice(
        res.provider === 'BREVO'
          ? `Verification link sent via Brevo to ${parsedEmail.data}. Open your inbox and click "Verify Recovery Email" (or paste the link below).`
          : `Verification link sent to ${parsedEmail.data}. Open your inbox and either click the link OR copy-paste the verification link URL below.`
      );
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to send verification link.');
    } finally {
      setSendingLink(false);
    }
  };

  const handleVerifyLink = async () => {
    setError(null);
    setInfoNotice(null);

    const parsedEmail = recoveryEmailSchema.safeParse(recoveryEmail);
    if (!parsedEmail.success) {
      setError(parsedEmail.error.errors[0]?.message || 'Enter a valid personal recovery email first.');
      return;
    }

    const cleanUrl = verificationUrlInput.trim();
    if (!cleanUrl) {
      setError('Paste the full verification URL from your email inbox (or open the emailed link).');
      return;
    }

    setVerifyingLink(true);
    try {
      const res = await authService.completeRecoveryEmailLinkVerification(
        parsedEmail.data,
        cleanUrl,
        currentUser.uid
      );
      setVerifiedRecoveryEmail(res.verifiedEmail);
      setInfoNotice(
        `Verified! ${res.verifiedEmail} is confirmed. You can now finalize your faculty profile.`
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Failed to verify the pasted email link.'
      );
    } finally {
      setVerifyingLink(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const parsed = tgProfileSchema.safeParse({
      fullName: fullName.trim(),
      contactNumber: contactNumber.trim(),
    });
    if (!parsed.success) {
      setError(parsed.error.errors[0]?.message || 'Check your profile details.');
      return;
    }

    const parsedEmail = recoveryEmailSchema.safeParse(recoveryEmail);
    if (!parsedEmail.success) {
      setError(parsedEmail.error.errors[0]?.message || 'Enter a valid personal recovery email.');
      return;
    }

    if (!isEmailVerified || !verifiedRecoveryEmail) {
      setError(
        'Verify your personal recovery email via Firebase Email Link (redirect or paste URL) before finalizing.'
      );
      return;
    }

    setSaving(true);
    try {
      await authService.finalizeTGProfileWithVerifiedEmail({
        uid: currentUser.uid,
        fullName: fullName.trim(),
        contactNumber: contactNumber.trim(),
        recoveryEmail: verifiedRecoveryEmail,
      });
      onComplete();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Failed to finalize TG onboarding.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-900 via-[#0f2050] to-slate-900 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-lg w-full overflow-hidden shadow-2xl">
        <div className="bg-slate-900 text-white p-6 flex items-start justify-between">
          <div>
            <h3 className="font-bold text-lg">Teacher Guardian Profile &amp; Recovery Registration</h3>
            <p className="text-xs text-slate-300 mt-0.5">
              Institutional ID: <span className="font-mono text-yellow-400">{currentUser.loginId}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="text-xs text-slate-300 hover:text-white flex items-center gap-1 px-2.5 py-1.5 rounded-lg hover:bg-slate-800"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 text-xs">
          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl flex items-start gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-500" />
              <span>{error}</span>
            </div>
          )}

          {infoNotice && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5 text-emerald-600" />
              <span>{infoNotice}</span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-slate-600 font-bold mb-1">Full Faculty Name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full p-2.5 border border-slate-300 rounded-xl"
              />
            </div>
            <div>
              <label className="block text-slate-600 font-bold mb-1">10-Digit Mobile No.</label>
              <input
                type="tel"
                required
                maxLength={10}
                value={contactNumber}
                onChange={(e) => setContactNumber(e.target.value)}
                placeholder="98XXXXXXXX"
                className="w-full p-2.5 border border-slate-300 rounded-xl font-mono"
              />
            </div>
          </div>

          <div className="p-4 bg-blue-50/70 border border-blue-200 rounded-2xl space-y-3">
            <div className="flex items-start gap-2">
              <Mail className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold text-slate-900">
                  Personal Recovery Email <span className="text-rose-500">*</span>
                </div>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  Used <strong>ONLY for Forgot Password recovery</strong>. Always sign in with{' '}
                  <span className="font-mono font-semibold text-blue-800">{currentUser.loginId}</span>, never your personal email.
                </p>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="email"
                required
                value={recoveryEmail}
                onChange={(e) => {
                  setRecoveryEmail(e.target.value);
                  setVerifiedRecoveryEmail(null);
                  setError(null);
                }}
                placeholder="faculty.personal@gmail.com"
                className="flex-1 p-2.5 border border-slate-300 rounded-xl bg-white"
              />
              <button
                type="button"
                disabled={sendingLink || verifyingLink}
                onClick={handleSendVerificationLink}
                className="px-3.5 py-2.5 bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 text-white rounded-xl font-bold flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {sendingLink
                    ? 'Sending Link…'
                    : linkSentInfo
                    ? 'Resend Verification Link'
                    : 'Send Verification Link'}
                </span>
              </button>
            </div>

            {linkSentInfo?.usedFallbackAuthDomain && (
              <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 space-y-1.5">
                <div className="font-bold">AI Studio Preview Copy-Paste Mode Active</div>
                <p>
                  Firebase hides the raw URL behind the blue <strong>&ldquo;Sign in to …&rdquo;</strong> link in Gmail. To copy it without clicking: <strong>Right-click &ldquo;Sign in to …&rdquo; → Copy link address</strong> (or long-press on mobile → Copy URL), then paste it below. (Or click the link and copy the URL from the new tab&rsquo;s address bar.)
                </p>
                {linkSentInfo.previewHost && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-amber-200/70">
                    <span className="text-[10px]">For 1-click auto-redirect, add domain to Firebase Authorized Domains:</span>
                    <code className="px-1.5 py-0.5 bg-white border border-amber-300 rounded font-mono text-[10px]">
                      {linkSentInfo.previewHost}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(linkSentInfo.previewHost);
                        setCopiedHost(true);
                        setTimeout(() => setCopiedHost(false), 2000);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-200 hover:bg-amber-300 text-amber-950 rounded font-bold text-[10px]"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{copiedHost ? 'Copied' : 'Copy Domain'}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {isEmailVerified ? (
              <div className="p-2.5 bg-emerald-100/80 border border-emerald-300 rounded-xl text-emerald-900 text-xs font-semibold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>Recovery Email Verified: {verifiedRecoveryEmail}</span>
              </div>
            ) : (
              <div className="space-y-1.5">
                <label className="block text-slate-700 font-bold">
                  Paste Verification URL from Email (Right-click &ldquo;Sign in to …&rdquo; → Copy link address)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={verificationUrlInput}
                    onChange={(e) => setVerificationUrlInput(e.target.value)}
                    placeholder="https://ai-studio-project-gatepass.firebaseapp.com/__/auth/action?..."
                    className="flex-1 p-2.5 border border-blue-300 rounded-xl text-xs font-mono bg-white"
                  />
                  <button
                    type="button"
                    disabled={verifyingLink || !verificationUrlInput.trim()}
                    onClick={handleVerifyLink}
                    className="px-3.5 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 disabled:text-slate-500 text-white rounded-xl font-bold flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Link2 className="w-3.5 h-3.5" />
                    <span>{verifyingLink ? 'Verifying…' : 'Verify Email Link'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900 flex items-start gap-2">
            <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" />
            <span>
              <strong>Permanent Record:</strong> Once verified and submitted, your faculty profile and recovery email are permanently locked and cannot be edited later.
            </span>
          </div>

          <button
            type="submit"
            disabled={saving || !isEmailVerified}
            className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:text-slate-500 text-white font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 text-sm"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{saving ? 'Finalizing Profile…' : 'Finalize & Complete TG Onboarding'}</span>
          </button>
        </form>
      </div>
    </div>
  );
};
