import React, { useState, useEffect, useRef } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  LogOut,
  Mail,
  Send,
  ShieldCheck,
  Lock,
  Loader2,
} from 'lucide-react';
import {
  UserAccount,
  TGProfile,
  tgProfileSchema,
  recoveryEmailSchema,
} from '../../types';
import { authService } from '../../services/authService';
import {
  loadTgDraft,
  saveTgDraft,
  clearTgDraft,
} from '../../utils/onboardingDraftStorage';
import { formatUserErrorMessage } from '../../utils/errorMessage';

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
  const [linkSentTo, setLinkSentTo] = useState<string | null>(null);
  const [sendingLink, setSendingLink] = useState(false);
  const [verifyingLink, setVerifyingLink] = useState(false);
  const [verifiedRecoveryEmail, setVerifiedRecoveryEmail] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);

  const autoVerifiedUrlRef = useRef<string | null>(null);
  const draftHydratedUidRef = useRef<string | null>(null);
  const recoveryEmailRef = useRef(recoveryEmail);
  recoveryEmailRef.current = recoveryEmail;

  // Hydrate persisted TG registration draft across email verification redirects
  useEffect(() => {
    if (!isOpen || !currentUser.uid) return;
    if (draftHydratedUidRef.current === currentUser.uid) return;

    let active = true;

    const hydrate = async () => {
      const draft = await loadTgDraft(currentUser.uid);
      if (!active) return;

      if (draft) {
        if (draft.fullName) setFullName(draft.fullName);
        if (draft.contactNumber) setContactNumber(draft.contactNumber);

        if (initialVerificationEmail) {
          setRecoveryEmail(initialVerificationEmail.trim().toLowerCase());
        } else if (draft.recoveryEmail) {
          setRecoveryEmail(draft.recoveryEmail);
        }

        if (
          draft.verifiedRecoveryEmail &&
          draft.recoveryEmail &&
          draft.verifiedRecoveryEmail === draft.recoveryEmail.trim().toLowerCase() &&
          (!initialVerificationEmail ||
            initialVerificationEmail.trim().toLowerCase() === draft.verifiedRecoveryEmail)
        ) {
          setVerifiedRecoveryEmail(draft.verifiedRecoveryEmail);
        }
      } else {
        setFullName(existingProfile?.fullName || currentUser.displayName || '');
        setContactNumber(existingProfile?.contactNumber || '');
        if (initialVerificationEmail) {
          setRecoveryEmail(initialVerificationEmail.trim().toLowerCase());
        }
      }

      setError(null);
      draftHydratedUidRef.current = currentUser.uid;
    };

    void hydrate();

    return () => {
      active = false;
    };
  }, [
    isOpen,
    currentUser.uid,
    currentUser.displayName,
    existingProfile,
    initialVerificationEmail,
  ]);

  // Continuously save TG onboarding fields across email verification redirects
  useEffect(() => {
    if (!isOpen || !currentUser.uid) return;
    if (draftHydratedUidRef.current !== currentUser.uid) return;

    void saveTgDraft({
      uid: currentUser.uid,
      fullName,
      contactNumber,
      recoveryEmail,
      verifiedRecoveryEmail,
    });
  }, [
    isOpen,
    currentUser.uid,
    fullName,
    contactNumber,
    recoveryEmail,
    verifiedRecoveryEmail,
  ]);

  // Auto-complete 1-click verification when opened via emailed verification link
  useEffect(() => {
    if (!isOpen || !initialVerificationUrl) return;
    if (autoVerifiedUrlRef.current === initialVerificationUrl) return;

    const cleanEmail = (initialVerificationEmail || recoveryEmailRef.current || '')
      .trim()
      .toLowerCase();
    if (cleanEmail) {
      setRecoveryEmail(cleanEmail);
    }

    if (!cleanEmail) {
      setError('Could not read the recovery email from your verification link. Enter your email and click "Send Verification Link" to receive a fresh link.');
      return;
    }

    const parsedEmail = recoveryEmailSchema.safeParse(cleanEmail);
    if (!parsedEmail.success) {
      setError(parsedEmail.error.errors[0]?.message || 'Invalid personal recovery email in verification link.');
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
          `Personal recovery email (${res.verifiedEmail}) verified! Confirm your preserved faculty details below to complete onboarding.`
        );
      })
      .catch((err: unknown) => {
        setError(
          formatUserErrorMessage(
            err,
            'Verification link could not be confirmed. Click "Resend Verification Link" to send a fresh verification email.'
          )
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
      await saveTgDraft({
        uid: currentUser.uid,
        fullName,
        contactNumber,
        recoveryEmail: parsedEmail.data,
        verifiedRecoveryEmail: null,
      });

      await authService.sendRecoveryEmailVerificationLink(
        parsedEmail.data,
        currentUser.uid
      );
      setVerifiedRecoveryEmail(null);
      setLinkSentTo(parsedEmail.data);
      setInfoNotice(
        `Verification link sent to ${parsedEmail.data}. Open your email and click "Verify Recovery Email" — your entered details are saved automatically.`
      );
    } catch (err: unknown) {
      setError(formatUserErrorMessage(err, 'Failed to send verification link.'));
    } finally {
      setSendingLink(false);
    }
  };

  const handleSignOutClick = async () => {
    try {
      if (currentUser.uid) {
        await clearTgDraft(currentUser.uid);
      }
    } catch {
      // Ignore draft cleanup failure on sign out
    } finally {
      await onLogout().catch(() => {});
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
        'Verify your personal recovery email by clicking the link sent to your inbox before finalizing.'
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
      await clearTgDraft(currentUser.uid);
      onComplete();
    } catch (err: unknown) {
      setError(
        formatUserErrorMessage(err, 'Failed to finalize TG onboarding.')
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
            onClick={() => void handleSignOutClick()}
            className="text-xs text-slate-300 hover:text-white flex items-center gap-1 px-2.5 py-1.5 rounded-lg hover:bg-slate-800"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign out</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 text-xs">
          {verifyingLink && (
            <div className="p-3 bg-blue-50 border border-blue-200 text-blue-900 rounded-xl flex items-center gap-2 font-semibold">
              <Loader2 className="w-4 h-4 animate-spin text-blue-700 shrink-0" />
              <span>Verifying your recovery email link automatically…</span>
            </div>
          )}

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
                onClick={() => void handleSendVerificationLink()}
                className="px-3.5 py-2.5 bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 text-white rounded-xl font-bold flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {sendingLink
                    ? 'Sending Link…'
                    : linkSentTo || error
                    ? 'Resend Verification Link'
                    : 'Send Verification Link'}
                </span>
              </button>
            </div>

            {isEmailVerified ? (
              <div className="p-2.5 bg-emerald-100/80 border border-emerald-300 rounded-xl text-emerald-900 text-xs font-semibold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                <span>Recovery Email Verified: {verifiedRecoveryEmail}</span>
              </div>
            ) : (
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Click <strong>Send Verification Link</strong>, then open the verification button inside your email inbox. You will return here automatically with your entered details saved.
              </p>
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
