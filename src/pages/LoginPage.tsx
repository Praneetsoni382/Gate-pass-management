import { useState, useEffect } from 'react';
import {
  Eye,
  EyeOff,
  LogIn,
  AlertCircle,
  MailCheck,
  RefreshCw,
  KeyRound,
  ArrowLeft,
  CheckCircle2,
  ShieldCheck,
  Link2,
  Copy,
  Send,
} from 'lucide-react';
import {
  authService,
  BackendConfigurationError,
  FIXED_HOD_EMAIL,
} from '../services/authService';
import { UserAccount, changePasswordSchema, recoveryEmailSchema } from '../types';

export interface InitialPasswordRecoveryRedirect {
  url: string;
  challengeId: string;
  loginId: string;
  recoveryEmail: string;
}

interface LoginPageProps {
  onLoginSuccess: (user: UserAccount) => void;
  initialError?: string | null;
  initialPasswordRecovery?: InitialPasswordRecoveryRedirect | null;
  onClearPasswordRecovery?: () => void;
  onOpenResetOobCode?: (oobCode: string) => void;
}

export function LoginPage({
  onLoginSuccess,
  initialError = null,
  initialPasswordRecovery = null,
  onClearPasswordRecovery,
  onOpenResetOobCode,
}: LoginPageProps) {
  const [loginId, setLoginId] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [needsVerification, setNeedsVerification] = useState(false);
  const [verificationSent, setVerificationSent] = useState(false);

  // Forgot password state
  const [showForgot, setShowForgot] = useState(Boolean(initialPasswordRecovery));
  const [resetEmail, setResetEmail] = useState(initialPasswordRecovery?.loginId || '');
  const [confirmRecoveryEmail, setConfirmRecoveryEmail] = useState(
    initialPasswordRecovery?.recoveryEmail || ''
  );
  const [requiresRecoveryEmailConfirm, setRequiresRecoveryEmailConfirm] = useState(
    Boolean(initialPasswordRecovery)
  );
  const [backendStatus, setBackendStatus] = useState<{
    checked: boolean;
    adminSdkConfigured: boolean;
    emailProviderConfigured: boolean;
    missingConfig: string[];
  }>({
    checked: false,
    adminSdkConfigured: true,
    emailProviderConfigured: true,
    missingConfig: [],
  });

  // Firebase Email Link challenge + paste-URL support
  const [activeChallengeId, setActiveChallengeId] = useState(
    initialPasswordRecovery?.challengeId || ''
  );
  const [linkSentInfo, setLinkSentInfo] = useState<{
    sentTo: string;
    redirectOrigin: string;
    usedFallbackAuthDomain: boolean;
    previewHost: string;
  } | null>(null);
  const [copiedHost, setCopiedHost] = useState(false);
  const [pastedUrlInput, setPastedUrlInput] = useState(initialPasswordRecovery?.url || '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showNewPwd, setShowNewPwd] = useState(false);

  const [resetLoading, setResetLoading] = useState(false);
  const [resetSuccess, setResetSuccess] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);

  useEffect(() => {
    if (!showForgot) return;
    let active = true;
    authService
      .getRecoveryBackendStatus()
      .then((status) => {
        if (!active) return;
        setBackendStatus({
          checked: true,
          adminSdkConfigured: status.adminSdkConfigured,
          emailProviderConfigured: status.emailProviderConfigured,
          missingConfig: status.missingConfig,
        });
        if (status.adminSdkConfigured && !status.emailProviderConfigured) {
          setRequiresRecoveryEmailConfirm(true);
        }
      })
      .catch(() => {
        if (!active) return;
        setBackendStatus((prev) => ({ ...prev, checked: true }));
      });
    return () => {
      active = false;
    };
  }, [showForgot]);

  useEffect(() => {
    if (!initialPasswordRecovery) return;
    setShowForgot(true);
    if (initialPasswordRecovery.loginId) setResetEmail(initialPasswordRecovery.loginId);
    if (initialPasswordRecovery.recoveryEmail) {
      setConfirmRecoveryEmail(initialPasswordRecovery.recoveryEmail);
    }
    if (initialPasswordRecovery.challengeId) {
      setActiveChallengeId(initialPasswordRecovery.challengeId);
    }
    setRequiresRecoveryEmailConfirm(true);
    setPastedUrlInput(initialPasswordRecovery.url);
    setResetSuccess(
      'Verification link captured from email redirect! Enter your new institutional password below to complete the reset.'
    );
  }, [initialPasswordRecovery]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNeedsVerification(false);

    if (!loginId.trim()) {
      setError('Please enter your institutional login ID or HOD email.');
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    setLoading(true);
    const result = await authService.loginWithEmailPassword(loginId, password);
    setLoading(false);

    if (result.user) {
      onLoginSuccess(result.user);
    } else if (result.needsEmailVerification) {
      setNeedsVerification(true);
      setError(result.error || 'Please verify your email address to continue.');
    } else {
      setError(result.error || 'Login failed. Please try again.');
    }
  };

  const handleResendVerification = async () => {
    const res = await authService.resendVerificationEmail();
    if (res.sent) {
      setVerificationSent(true);
      setError(null);
    } else if (res.error) {
      setError(res.error);
    }
  };

  const handleRefreshVerification = async () => {
    setLoading(true);
    const res = await authService.reloadCurrentUser();
    setLoading(false);
    if (res.user) {
      onLoginSuccess(res.user);
    } else {
      setError(res.error || 'Email is still not verified. Please check your inbox.');
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError(null);
    setResetSuccess(null);

    const target = resetEmail.trim().toLowerCase();
    if (!target) {
      setResetError('Enter your institutional login ID (@sistec.com / @tg.com) or HOD email.');
      return;
    }

    // HOD uses built-in Firebase password reset directly to FIXED_HOD_EMAIL
    if (target === FIXED_HOD_EMAIL) {
      setResetLoading(true);
      const res = await authService.sendHodPasswordReset(target);
      setResetLoading(false);
      if (res.sent) {
        setResetSuccess(
          `Password reset link sent to ${FIXED_HOD_EMAIL}. Click the link in your inbox or paste the reset URL below.`
        );
      } else {
        setResetError(res.error || 'Could not send HOD reset email.');
      }
      return;
    }

    if (!/@(sistec|tg)\.com$/i.test(target)) {
      setResetError(
        'Enter your institutional login ID (@sistec.com or @tg.com) or the HOD email in the first field — never your personal recovery email there.'
      );
      return;
    }

    if (requiresRecoveryEmailConfirm) {
      const parsedRecovery = recoveryEmailSchema.safeParse(confirmRecoveryEmail);
      if (!parsedRecovery.success) {
        setResetError(
          parsedRecovery.error.errors[0]?.message ||
            'Enter your registered personal recovery email to confirm ownership.'
        );
        return;
      }
    }

    setResetLoading(true);
    try {
      const result = await authService.requestForgotPasswordRecovery(
        target,
        requiresRecoveryEmailConfirm ? confirmRecoveryEmail.trim().toLowerCase() : undefined
      );

      if (result.requiresRecoveryEmailConfirmation) {
        setRequiresRecoveryEmailConfirm(true);
        setResetSuccess(result.message);
        return;
      }

      if (
        result.deliveryMode === 'FIREBASE_EMAIL_LINK' &&
        result.challengeId &&
        result.confirmedRecoveryEmail
      ) {
        const linkRes = await authService.sendPasswordResetVerificationEmailLink(
          result.confirmedRecoveryEmail,
          result.challengeId,
          target
        );
        setActiveChallengeId(result.challengeId);
        setLinkSentInfo({
          sentTo: result.confirmedRecoveryEmail,
          redirectOrigin: linkRes.redirectOrigin,
          usedFallbackAuthDomain: linkRes.usedFallbackAuthDomain,
          previewHost: linkRes.previewHost,
        });
        setResetSuccess(
          `Firebase verification link sent strictly to your registered personal recovery email (${result.confirmedRecoveryEmail}). Open your inbox and either click the link OR copy-paste its URL below.`
        );
        return;
      }

      setResetSuccess(result.message);
    } catch (err: unknown) {
      if (err instanceof BackendConfigurationError) {
        setResetError(
          `${err.message}${
            err.missingConfig.length > 0
              ? ` Missing server configuration: ${err.missingConfig.join(', ')}.`
              : ''
          }`
        );
      } else {
        setResetError(err instanceof Error ? err.message : 'Could not process recovery request.');
      }
    } finally {
      setResetLoading(false);
    }
  };

  const handleOpenOrApplyPastedUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError(null);
    setResetSuccess(null);

    const rawUrl = pastedUrlInput.trim();
    if (!rawUrl) {
      setResetError(
        'Paste the verification or reset link URL from your email inbox (Right-click "Sign in to …" or the reset link → Copy link address).'
      );
      return;
    }

    // Case A: Standard Firebase ?mode=resetPassword&oobCode=... link (from HOD reset or Resend/SMTP email)
    const oobCode = authService.extractPasswordResetOobCode(rawUrl);
    if (oobCode) {
      if (onOpenResetOobCode) {
        onOpenResetOobCode(oobCode);
      } else if (typeof window !== 'undefined') {
        window.location.href = `/?mode=resetPassword&oobCode=${encodeURIComponent(oobCode)}`;
      }
      return;
    }

    // Case B: Firebase Email Link (?mode=signIn&oobCode=...) -> confirm against challenge + set new password
    if (!authService.isFirebaseEmailVerificationLink(rawUrl)) {
      setResetError(
        'The pasted URL is not a valid Firebase password reset or verification link. Right-click the link in your email → "Copy link address" and paste the full https://... URL.'
      );
      return;
    }

    if (!activeChallengeId) {
      setResetError(
        'Request the Firebase verification link first by entering your Institutional Login ID and registered Personal Recovery Email above.'
      );
      return;
    }

    const parsedRecovery = recoveryEmailSchema.safeParse(confirmRecoveryEmail);
    if (!parsedRecovery.success) {
      setResetError(
        parsedRecovery.error.errors[0]?.message ||
          'Enter the registered personal recovery email that received this link.'
      );
      return;
    }

    const parsedPwd = changePasswordSchema.safeParse({
      newPassword,
      confirmPassword: confirmNewPassword,
    });
    if (!parsedPwd.success) {
      setResetError(
        parsedPwd.error.errors[0]?.message || 'New password does not meet security requirements.'
      );
      return;
    }

    setResetLoading(true);
    try {
      const done = await authService.completePasswordResetWithEmailLink({
        challengeId: activeChallengeId,
        recoveryEmail: parsedRecovery.data,
        verificationUrl: rawUrl,
        newPassword,
        confirmPassword: confirmNewPassword,
      });
      setActiveChallengeId('');
      setLinkSentInfo(null);
      setPastedUrlInput('');
      setNewPassword('');
      setConfirmNewPassword('');
      onClearPasswordRecovery?.();
      setResetSuccess(
        `Password updated for ${done.loginId} and prior sessions were revoked! Always sign in with ${done.loginId} — never your personal recovery email.`
      );
    } catch (err: unknown) {
      if (err instanceof BackendConfigurationError) {
        setResetError(err.message);
      } else {
        setResetError(
          err instanceof Error ? err.message : 'Failed to verify link and reset password.'
        );
      }
    } finally {
      setResetLoading(false);
    }
  };

  const passwordRules = [
    { label: '8+ chars', ok: newPassword.length >= 8 },
    { label: '1 Uppercase', ok: /[A-Z]/.test(newPassword) },
    { label: '1 Digit', ok: /[0-9]/.test(newPassword) },
    { label: '1 Special', ok: /[^A-Za-z0-9]/.test(newPassword) },
    { label: 'Match', ok: Boolean(newPassword) && newPassword === confirmNewPassword },
  ];

  const isPastedEmailLink = authService.isFirebaseEmailVerificationLink(pastedUrlInput);
  const showPasswordInputsForLinkReset =
    Boolean(activeChallengeId) || isPastedEmailLink;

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
                onError={(e) => {
                  (e.target as HTMLImageElement).style.display = 'none';
                }}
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

        {/* Card */}
        <div className="bg-white rounded-3xl shadow-2xl p-8 space-y-5 text-slate-900">
          {!showForgot ? (
            <>
              <div>
                <h2 className="text-lg font-black text-slate-900">Institutional Login</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Sign in with your SISTec Email &amp; Password credentials.
                </p>
              </div>

              {error && (
                <div className="flex items-start gap-3 bg-rose-50 border border-rose-200 rounded-xl p-3 text-rose-800 text-xs">
                  <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-500" />
                  <span>{error}</span>
                </div>
              )}

              {needsVerification && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2 text-xs text-amber-900">
                  <div className="flex items-center gap-2 font-bold">
                    <MailCheck className="w-4 h-4 text-amber-600" />
                    <span>HOD Email Verification Required</span>
                  </div>
                  <p>
                    {verificationSent
                      ? 'Verification email sent! Click the link in your inbox, then check status below.'
                      : 'The HOD email address must be verified before accessing administrative features.'}
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={handleResendVerification}
                      className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-semibold"
                    >
                      Resend Email
                    </button>
                    <button
                      type="button"
                      onClick={handleRefreshVerification}
                      className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-lg font-semibold flex items-center gap-1"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Check Status</span>
                    </button>
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4" noValidate>
                <div className="space-y-1.5">
                  <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Institutional Login ID / HOD Email
                  </label>
                  <input
                    type="email"
                    autoComplete="username"
                    value={loginId}
                    onChange={(e) => {
                      setLoginId(e.target.value);
                      setError(null);
                    }}
                    placeholder="e.g. rahul5a2k@sistec.com or amit9x4b@tg.com"
                    className="w-full px-4 py-3 border border-slate-300 rounded-xl text-sm bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setShowForgot(true);
                        setResetEmail(loginId);
                        setResetError(null);
                        setResetSuccess(null);
                      }}
                      className="text-xs font-semibold text-blue-600 hover:text-blue-800"
                    >
                      Forgot Password?
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      type={showPwd ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setError(null);
                      }}
                      placeholder="Enter your password"
                      className="w-full px-4 py-3 pr-12 border border-slate-300 rounded-xl text-sm bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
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

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-600 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-600 flex-shrink-0 mt-0.5" />
                <span>
                  Accounts are authenticated strictly via Firebase Email/Password. First-time Students &amp; TGs must set a permanent password and complete profile onboarding on login.
                </span>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-5 h-5 text-blue-700" />
                  <h2 className="text-lg font-black text-slate-900">Password Recovery</h2>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowForgot(false);
                    setResetError(null);
                    setResetSuccess(null);
                    onClearPasswordRecovery?.();
                  }}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-800 flex items-center gap-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Login</span>
                </button>
              </div>

              <p className="text-xs text-slate-600">
                Enter your <strong>institutional login ID</strong> (<span className="font-mono">@sistec.com</span> / <span className="font-mono">@tg.com</span>) or HOD email. Reset emails are sent exclusively to your verified personal recovery email — never sign in with that personal email.
              </p>

              {backendStatus.checked &&
                !backendStatus.adminSdkConfigured &&
                resetEmail.trim().toLowerCase() !== FIXED_HOD_EMAIL && (
                  <div className="p-3 bg-rose-50 border-2 border-rose-300 rounded-xl text-[11px] text-rose-900 space-y-1">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                      <span>Student/TG Password Reset Backend Not Configured</span>
                    </div>
                    <p>
                      Firebase Client SDK cannot reset a forgotten <span className="font-mono">@sistec.com</span> / <span className="font-mono">@tg.com</span> password without Firebase Admin SDK credentials on the server. Set{' '}
                      <code className="font-mono font-bold">FIREBASE_SERVICE_ACCOUNT_JSON</code> (or <code className="font-mono font-bold">GOOGLE_APPLICATION_CREDENTIALS</code>) in server environment variables so the backend can verify your registered recovery email and update your institutional password.
                    </p>
                  </div>
                )}

              {resetError && (
                <div className="flex items-start gap-2.5 bg-amber-50 border-2 border-amber-400 rounded-xl p-3 text-amber-950 text-xs font-medium">
                  <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-amber-700" />
                  <span>{resetError}</span>
                </div>
              )}

              {resetSuccess && (
                <div className="flex items-start gap-2.5 bg-emerald-50 border-2 border-emerald-400 rounded-xl p-3 text-emerald-950 text-xs font-medium">
                  <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5 text-emerald-600" />
                  <span>{resetSuccess}</span>
                </div>
              )}

              <form onSubmit={handleForgotSubmit} className="space-y-3.5">
                <div className="space-y-1">
                  <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Institutional Login ID / HOD Email
                  </label>
                  <input
                    type="email"
                    required
                    value={resetEmail}
                    onChange={(e) => {
                      setResetEmail(e.target.value);
                      setResetError(null);
                    }}
                    placeholder="e.g. aaravsharma7yac@sistec.com or amit9x4b@tg.com"
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl text-sm bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {requiresRecoveryEmailConfirm &&
                  resetEmail.trim().toLowerCase() !== FIXED_HOD_EMAIL && (
                    <div className="space-y-1">
                      <label className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                        Registered Personal Recovery Email
                      </label>
                      <input
                        type="email"
                        required
                        value={confirmRecoveryEmail}
                        onChange={(e) => {
                          setConfirmRecoveryEmail(e.target.value);
                          setResetError(null);
                        }}
                        placeholder="your.verified.personal@gmail.com"
                        className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl text-sm bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                      <p className="text-[11px] text-slate-500">
                        Must match the verified personal recovery email registered during onboarding.
                      </p>
                    </div>
                  )}

                <button
                  type="submit"
                  disabled={resetLoading}
                  className="w-full py-3 bg-blue-700 hover:bg-blue-800 disabled:bg-blue-400 text-white rounded-xl font-bold text-sm shadow-md transition-all flex items-center justify-center gap-2"
                >
                  <Send className="w-4 h-4" />
                  <span>
                    {resetLoading
                      ? 'Sending Verification Link…'
                      : requiresRecoveryEmailConfirm &&
                          resetEmail.trim().toLowerCase() !== FIXED_HOD_EMAIL
                        ? 'Send Firebase Recovery Link'
                        : 'Send Password Reset Link'}
                  </span>
                </button>
              </form>

              {linkSentInfo?.usedFallbackAuthDomain && (
                <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-[11px] text-amber-950 space-y-1.5">
                  <div className="font-bold">AI Studio Preview Copy-Paste Mode Active</div>
                  <p>
                    Firebase hides the raw URL behind the blue <strong>&ldquo;Sign in to …&rdquo;</strong> link in Gmail. <strong>Right-click &ldquo;Sign in to …&rdquo; → Copy link address</strong> (or click the link and copy the new tab&rsquo;s address bar URL), then paste it below.
                  </p>
                  {linkSentInfo.previewHost && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-amber-200">
                      <span className="text-[10px]">Add to Firebase Authorized Domains for 1-click redirect:</span>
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

              {/* Paste Email Verification / Reset Link URL box (supports both clicking link & copy-paste) */}
              <form
                onSubmit={handleOpenOrApplyPastedUrl}
                className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl space-y-3 text-xs"
              >
                <div className="font-bold text-slate-800 flex items-center gap-1.5">
                  <Link2 className="w-4 h-4 text-blue-700" />
                  <span>Verify via Clicked Link or Pasted Email URL</span>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] font-semibold text-slate-600">
                    Paste Reset / Verification Link from Inbox (Right-click email link → Copy link address)
                  </label>
                  <input
                    type="url"
                    value={pastedUrlInput}
                    onChange={(e) => {
                      setPastedUrlInput(e.target.value);
                      setResetError(null);
                    }}
                    placeholder="https://ai-studio-project-gatepass.firebaseapp.com/__/auth/action?..."
                    className="w-full p-2.5 border border-slate-300 rounded-xl text-xs font-mono bg-white text-slate-900"
                  />
                </div>

                {showPasswordInputsForLinkReset && (
                  <div className="space-y-2.5 pt-1 border-t border-slate-200">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-bold text-slate-700">
                        New Institutional Password
                      </label>
                      <div className="relative">
                        <input
                          type={showNewPwd ? 'text' : 'password'}
                          required
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="Create new strong password"
                          className="w-full px-3 py-2 pr-9 border border-slate-300 rounded-xl text-xs bg-white text-slate-900"
                        />
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={() => setShowNewPwd(!showNewPwd)}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                        >
                          {showNewPwd ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[11px] font-bold text-slate-700">
                        Confirm New Password
                      </label>
                      <input
                        type={showNewPwd ? 'text' : 'password'}
                        required
                        value={confirmNewPassword}
                        onChange={(e) => setConfirmNewPassword(e.target.value)}
                        placeholder="Re-enter new password"
                        className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white text-slate-900"
                      />
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {passwordRules.map((r) => (
                        <span
                          key={r.label}
                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            r.ok
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-200 text-slate-600'
                          }`}
                        >
                          {r.label}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={resetLoading || !pastedUrlInput.trim()}
                  className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 disabled:text-slate-500 text-white rounded-xl font-bold text-xs shadow transition-all"
                >
                  {resetLoading
                    ? 'Verifying & Updating…'
                    : showPasswordInputsForLinkReset
                      ? 'Verify Email Link & Update Password'
                      : 'Open Pasted Password Reset Link'}
                </button>
              </form>
            </>
          )}
        </div>

        <p className="text-center text-[11px] text-slate-500 pb-4">
          Empowering Minds… Enriching Futures…
        </p>
      </div>
    </div>
  );
}
