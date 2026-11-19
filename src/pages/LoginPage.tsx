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
  Mail,
  Lock,
  Zap,
  GraduationCap,
  MapPin,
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
    <div className="min-h-screen flex flex-col justify-between bg-[#041536] text-white font-['Plus_Jakarta_Sans',sans-serif] overflow-x-hidden relative">
      {/* Main Hero Viewport Area (Backdrop + Left HOD Cabin + Right Campus Shadow + Header + 3-Col Content) */}
      <div className="relative flex-1 flex flex-col overflow-hidden">
        {/* Deep Midnight Navy & Royal Blue Geometric Backdrop */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden"
          style={{
            background:
              'radial-gradient(circle at 60% 24%, rgba(25, 86, 214, 0.42) 0%, rgba(7, 30, 84, 0.92) 48%, #041536 100%)',
          }}
        >
          <div
            className="absolute -top-28 -right-16 w-[660px] h-[660px] opacity-30 rotate-12 animate-auth-float"
            style={{
              background:
                'linear-gradient(135deg, rgba(79, 156, 249, 0.35) 0%, rgba(12, 42, 108, 0) 68%)',
              clipPath: 'polygon(18% 0%, 100% 0%, 82% 100%, 0% 72%)',
            }}
          />
          <div className="hidden lg:grid grid-cols-5 gap-3 absolute right-8 top-28 opacity-25">
            {Array.from({ length: 20 }).map((_, idx) => (
              <span key={idx} className="w-1.5 h-1.5 rounded-full bg-sky-300" />
            ))}
          </div>
        </div>

        {/* Left Section: Authentic HOD Cabin Photograph (Student, HOD, Phones & FIRST YEAR HOD nameplate clearly visible) */}
        <div
          aria-hidden="true"
          className="hidden lg:block pointer-events-none absolute left-0 top-0 bottom-0 w-[41%] xl:w-[40%] z-10 overflow-hidden"
          style={{
            WebkitMaskImage:
              'linear-gradient(to right, black 0%, black 76%, transparent 99%)',
            maskImage:
              'linear-gradient(to right, black 0%, black 76%, transparent 99%)',
          }}
        >
          <img
            src="/assets/aistudio/image_36aaac1c.png"
            alt=""
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover object-[50%_50%]"
          />
          {/* Subtle top gradient integration into midnight navy header */}
          <div
            className="absolute inset-x-0 top-0 h-20"
            style={{
              background:
                'linear-gradient(to bottom, #041536 0%, rgba(4, 21, 54, 0.58) 45%, rgba(4, 21, 54, 0) 100%)',
            }}
          />
          {/* Subtle bottom edge blend into midnight navy footer */}
          <div
            className="absolute inset-x-0 bottom-0 h-16"
            style={{
              background:
                'linear-gradient(to top, #041536 0%, rgba(4, 21, 54, 0.72) 48%, rgba(4, 21, 54, 0) 100%)',
            }}
          />
        </div>

        {/* Right Side Only: Prominent SISTec Campus Light-Shadow Backdrop behind "Your Campus. Your Identity. Your Digital Access." */}
        <div
          aria-hidden="true"
          className="hidden lg:block pointer-events-none absolute right-0 top-0 bottom-0 w-[45%] xl:w-[43%] z-10 overflow-hidden"
          style={{
            WebkitMaskImage:
              'linear-gradient(to right, transparent 0%, rgba(0, 0, 0, 0.42) 26%, black 62%, black 100%)',
            maskImage:
              'linear-gradient(to right, transparent 0%, rgba(0, 0, 0, 0.42) 26%, black 62%, black 100%)',
          }}
        >
          <img
            src="/assets/aistudio/image_9ea0983f.png"
            alt=""
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover object-[55%_36%] opacity-40 brightness-105 contrast-105"
          />
          {/* Balanced midnight-navy scrim so campus building stands out while keeping right-side text crisp */}
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(105deg, rgba(4, 21, 54, 0.72) 0%, rgba(4, 21, 54, 0.36) 50%, rgba(4, 21, 54, 0.22) 100%)',
            }}
          />
          <div
            className="absolute inset-x-0 top-0 h-20"
            style={{
              background:
                'linear-gradient(to bottom, #041536 0%, rgba(4, 21, 54, 0.55) 48%, rgba(4, 21, 54, 0) 100%)',
            }}
          />
          <div
            className="absolute inset-x-0 bottom-0 h-20"
            style={{
              background:
                'linear-gradient(to top, #041536 0%, rgba(4, 21, 54, 0.65) 48%, rgba(4, 21, 54, 0) 100%)',
            }}
          />
        </div>

      {/* Top Institutional Header */}
      <header className="relative z-30 w-full max-w-[1440px] mx-auto px-4 sm:px-8 pt-2.5 pb-1 flex items-center justify-between gap-4 shrink-0">
        <div className="hidden lg:block w-52 shrink-0" aria-hidden="true" />

        <div className="flex flex-wrap items-center justify-center gap-3 sm:gap-4 mx-auto">
          <div className="bg-white p-1 rounded-xl shadow-[0_6px_22px_rgba(0,0,0,0.45)] shrink-0">
            <img
              src="/assets/sistec-logo.png"
              alt="SISTec Logo"
              referrerPolicy="no-referrer"
              className="h-9 sm:h-10 w-auto object-contain"
              onError={(e) => {
                const img = e.target as HTMLImageElement;
                if (!img.dataset.fallbackApplied) {
                  img.dataset.fallbackApplied = '1';
                  img.src = '/assets/aistudio/image_c7f78129.png';
                } else {
                  img.style.display = 'none';
                }
              }}
            />
          </div>

          <span className="hidden sm:block h-8 w-px bg-white/40" aria-hidden="true" />

          <span className="text-2xl sm:text-[28px] font-extrabold tracking-tight text-white leading-none drop-shadow-sm">
            SISTec
          </span>

          <span className="hidden sm:block h-8 w-px bg-white/40" aria-hidden="true" />

          <div className="text-center sm:text-left">
            <p className="text-xs sm:text-[14px] font-extrabold text-[#FFBE16] uppercase tracking-wider leading-tight">
              Digital Gate Pass System
            </p>
            <p className="text-[11px] sm:text-xs font-medium text-blue-100/95 leading-snug">
              Sagar Institute of Science &amp; Technology, Bhopal
            </p>
          </div>
        </div>

        <div className="hidden lg:flex flex-col items-end w-52 shrink-0 text-right">
          <span className="text-xs italic font-medium text-white/90 whitespace-nowrap">
            Building Careers... Shaping Tomorrow...
          </span>
          <svg
            viewBox="0 0 180 12"
            fill="none"
            className="w-36 h-2 mt-0.5"
            aria-hidden="true"
          >
            <path
              d="M4 9C55 2 122 1 176 8"
              stroke="url(#headerGoldArc)"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            <defs>
              <linearGradient
                id="headerGoldArc"
                x1="4"
                y1="9"
                x2="176"
                y2="8"
                gradientUnits="userSpaceOnUse"
              >
                <stop stopColor="#FFBE16" stopOpacity="0.15" />
                <stop offset="0.5" stopColor="#FFBE16" />
                <stop offset="1" stopColor="#f59e0b" stopOpacity="0.4" />
              </linearGradient>
            </defs>
          </svg>
        </div>
      </header>

      {/* Main 3-Column Hero Content */}
      <main className="relative z-30 flex-1 flex items-center w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-2">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 items-center gap-6 lg:gap-4">
          {/* Desktop Spacer over Left HOD Cabin Photography */}
          <div className="hidden lg:block lg:col-span-4" aria-hidden="true" />

          {/* Center Section: Deep Navy Glassmorphism Institutional Login / Password Recovery Card */}
          <div className="w-full max-w-[408px] mx-auto lg:col-span-4 relative z-30 animate-auth-fade-up">
            <div
              className="relative backdrop-blur-xl rounded-[24px] border border-[#4c86f7]/60 shadow-[0_24px_70px_rgba(2,8,28,0.82),0_0_34px_rgba(37,99,235,0.28)] px-5 sm:px-7 pt-8 pb-6 text-white"
              style={{
                background:
                  'linear-gradient(160deg, rgba(16, 52, 134, 0.92) 0%, rgba(7, 26, 74, 0.96) 55%, rgba(4, 17, 50, 0.98) 100%)',
              }}
            >
              {/* Subtle top-left golden corner edge glint */}
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0 left-5 w-16 h-[2px] rounded-full bg-gradient-to-r from-[#FFBE16] to-transparent opacity-85"
              />

              {/* Top Glowing Circular Lock / Recovery Badge */}
              <div className="w-14 h-14 -mt-14 mb-2.5 rounded-full bg-gradient-to-b from-[#3b82f6] to-[#1d4ed8] border-2 border-[#93c5fd]/75 shadow-[0_0_26px_rgba(59,130,246,0.75)] flex items-center justify-center mx-auto text-white">
                {!showForgot ? (
                  <Lock className="w-6 h-6" />
                ) : (
                  <KeyRound className="w-6 h-6" />
                )}
              </div>

              {!showForgot ? (
                <>
                  <div className="text-center mb-4">
                    <h1 className="text-[22px] sm:text-[24px] font-extrabold tracking-tight">
                      <span className="text-white">Institutional </span>
                      <span className="text-[#FFBE16]">Login</span>
                    </h1>
                    <p className="text-xs font-medium text-blue-100/90 mt-1">
                      Sign in with your SISTec Email &amp; Password credentials.
                    </p>
                  </div>

                  {error && (
                    <div className="mb-3.5 flex items-start gap-2.5 bg-rose-950/90 border border-rose-400/60 rounded-xl p-3 text-rose-100 text-xs font-medium">
                      <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-300" />
                      <span>{error}</span>
                    </div>
                  )}

                  {needsVerification && (
                    <div className="mb-3.5 bg-amber-950/85 border border-amber-400/60 rounded-xl p-3 space-y-2 text-xs text-amber-100">
                      <div className="flex items-center gap-2 font-bold text-[#FFBE16]">
                        <MailCheck className="w-4 h-4" />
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
                          className="px-3 py-1.5 bg-[#FFBE16] hover:bg-[#fcd34d] text-[#041536] rounded-lg font-bold transition-colors"
                        >
                          Resend Email
                        </button>
                        <button
                          type="button"
                          onClick={handleRefreshVerification}
                          className="px-3 py-1.5 bg-blue-700 hover:bg-blue-600 text-white rounded-lg font-semibold flex items-center gap-1 transition-colors"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>Check Status</span>
                        </button>
                      </div>
                    </div>
                  )}

                  <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
                    <div className="space-y-1.5">
                      <label className="flex items-center gap-1.5 text-[11px] font-extrabold text-white uppercase tracking-wider">
                        <Mail className="w-3.5 h-3.5 text-white" />
                        <span>Institutional Login ID / HOD Email</span>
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
                        className="w-full px-4 py-2.5 border border-[#4572cc]/70 rounded-full text-sm font-medium bg-[#0d2763]/90 focus:bg-[#11317a] text-white placeholder:text-blue-200/60 focus:outline-none focus:ring-2 focus:ring-[#60a5fa]/45 focus:border-[#60a5fa] transition-all duration-200"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-1.5 text-[11px] font-extrabold text-white uppercase tracking-wider">
                          <Lock className="w-3.5 h-3.5 text-white" />
                          <span>Password</span>
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setShowForgot(true);
                            setResetEmail(loginId);
                            setResetError(null);
                            setResetSuccess(null);
                          }}
                          className="text-xs font-bold text-[#FFBE16] hover:text-[#fde047] hover:underline transition-colors"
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
                          className="w-full px-4 py-2.5 pr-11 border border-[#4572cc]/70 rounded-full text-sm font-medium bg-[#0d2763]/90 focus:bg-[#11317a] text-white placeholder:text-blue-200/60 focus:outline-none focus:ring-2 focus:ring-[#60a5fa]/45 focus:border-[#60a5fa] transition-all duration-200"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPwd(!showPwd)}
                          aria-label={showPwd ? 'Hide password' : 'Show password'}
                          className="absolute right-4 top-1/2 -translate-y-1/2 text-blue-100/80 hover:text-white transition-colors"
                          tabIndex={-1}
                        >
                          {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>

                    <button
                      type="submit"
                      disabled={loading}
                      className="w-full py-3 bg-gradient-to-r from-[#FFBE16] via-[#fbbf24] to-[#f59e0b] hover:from-[#fcd34d] hover:to-[#fbbf24] hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-60 disabled:hover:translate-y-0 text-[#041536] rounded-full font-extrabold text-[15px] shadow-[0_10px_28px_rgba(255,190,22,0.38)] hover:shadow-[0_14px_32px_rgba(255,190,22,0.52)] transition-all duration-200 flex items-center justify-center gap-2"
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
                </>
              ) : (
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between">
                    <h2 className="text-lg font-extrabold text-white">
                      Password <span className="text-[#FFBE16]">Recovery</span>
                    </h2>
                    <button
                      type="button"
                      onClick={() => {
                        setShowForgot(false);
                        setResetError(null);
                        setResetSuccess(null);
                        onClearPasswordRecovery?.();
                      }}
                      className="text-xs font-bold text-[#FFBE16] hover:text-[#fde047] flex items-center gap-1 transition-colors"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Back to Login</span>
                    </button>
                  </div>

                  <p className="text-xs text-blue-100/90 leading-relaxed">
                    Enter your <strong className="text-white">institutional login ID</strong> (<span className="font-mono text-[#FFBE16]">@sistec.com</span> / <span className="font-mono text-[#FFBE16]">@tg.com</span>) or HOD email. Reset emails are sent exclusively to your verified personal recovery email — never sign in with that personal email.
                  </p>

                  {backendStatus.checked &&
                    !backendStatus.adminSdkConfigured &&
                    resetEmail.trim().toLowerCase() !== FIXED_HOD_EMAIL && (
                      <div className="p-3 bg-rose-950/90 border border-rose-400/60 rounded-xl text-[11px] text-rose-100 space-y-1">
                        <div className="font-bold flex items-center gap-1.5 text-rose-200">
                          <AlertCircle className="w-4 h-4 text-rose-300 shrink-0" />
                          <span>Student/TG Password Reset Backend Not Configured</span>
                        </div>
                        <p>
                          Firebase Client SDK cannot reset a forgotten <span className="font-mono">@sistec.com</span> / <span className="font-mono">@tg.com</span> password without Firebase Admin SDK credentials on the server. Set{' '}
                          <code className="font-mono font-bold text-[#FFBE16]">FIREBASE_SERVICE_ACCOUNT_JSON</code> (or <code className="font-mono font-bold text-[#FFBE16]">GOOGLE_APPLICATION_CREDENTIALS</code>) in server environment variables so the backend can verify your registered recovery email and update your institutional password.
                        </p>
                      </div>
                    )}

                  {resetError && (
                    <div className="flex items-start gap-2.5 bg-amber-950/90 border border-amber-400/60 rounded-xl p-3 text-amber-100 text-xs font-medium">
                      <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-[#FFBE16]" />
                      <span>{resetError}</span>
                    </div>
                  )}

                  {resetSuccess && (
                    <div className="flex items-start gap-2.5 bg-emerald-950/90 border border-emerald-400/60 rounded-xl p-3 text-emerald-100 text-xs font-medium">
                      <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5 text-emerald-300" />
                      <span>{resetSuccess}</span>
                    </div>
                  )}

                  <form onSubmit={handleForgotSubmit} className="space-y-3">
                    <div className="space-y-1">
                      <label className="text-[11px] font-extrabold text-white uppercase tracking-wider">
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
                        className="w-full px-4 py-2.5 border border-[#4572cc]/70 rounded-xl text-sm bg-[#0d2763]/90 focus:bg-[#11317a] text-white placeholder:text-blue-200/60 focus:outline-none focus:ring-2 focus:ring-[#60a5fa]/45 focus:border-[#60a5fa] transition-all"
                      />
                    </div>

                    {requiresRecoveryEmailConfirm &&
                      resetEmail.trim().toLowerCase() !== FIXED_HOD_EMAIL && (
                        <div className="space-y-1">
                          <label className="text-[11px] font-extrabold text-white uppercase tracking-wider">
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
                            className="w-full px-4 py-2.5 border border-[#4572cc]/70 rounded-xl text-sm bg-[#0d2763]/90 focus:bg-[#11317a] text-white placeholder:text-blue-200/60 focus:outline-none focus:ring-2 focus:ring-[#60a5fa]/45 focus:border-[#60a5fa] transition-all"
                          />
                          <p className="text-[11px] text-blue-200/80">
                            Must match the verified personal recovery email registered during onboarding.
                          </p>
                        </div>
                      )}

                    <button
                      type="submit"
                      disabled={resetLoading}
                      className="w-full py-2.5 bg-gradient-to-r from-[#FFBE16] to-[#f59e0b] hover:from-[#fcd34d] hover:to-[#fbbf24] disabled:opacity-60 text-[#041536] rounded-full font-extrabold text-sm shadow-md transition-all flex items-center justify-center gap-2"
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
                    <div className="p-3 bg-amber-950/85 border border-amber-400/50 rounded-xl text-[11px] text-amber-100 space-y-1.5">
                      <div className="font-bold text-[#FFBE16]">AI Studio Preview Copy-Paste Mode Active</div>
                      <p>
                        Firebase hides the raw URL behind the blue <strong>&ldquo;Sign in to …&rdquo;</strong> link in Gmail. <strong>Right-click &ldquo;Sign in to …&rdquo; → Copy link address</strong> (or click the link and copy the new tab&rsquo;s address bar URL), then paste it below.
                      </p>
                      {linkSentInfo.previewHost && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-amber-400/30">
                          <span className="text-[10px]">Add to Firebase Authorized Domains for 1-click redirect:</span>
                          <code className="px-1.5 py-0.5 bg-[#041536] border border-amber-400/40 rounded font-mono text-[10px] text-[#FFBE16]">
                            {linkSentInfo.previewHost}
                          </code>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard?.writeText(linkSentInfo.previewHost);
                              setCopiedHost(true);
                              setTimeout(() => setCopiedHost(false), 2000);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#FFBE16] hover:bg-[#fcd34d] text-[#041536] rounded font-bold text-[10px]"
                          >
                            <Copy className="w-3 h-3" />
                            <span>{copiedHost ? 'Copied' : 'Copy Domain'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Paste Email Verification / Reset Link URL box */}
                  <form
                    onSubmit={handleOpenOrApplyPastedUrl}
                    className="p-3 bg-[#091f54]/80 border border-[#3d68bd]/55 rounded-2xl space-y-2.5 text-xs"
                  >
                    <div className="font-bold text-white flex items-center gap-1.5">
                      <Link2 className="w-4 h-4 text-[#FFBE16]" />
                      <span>Verify via Clicked Link or Pasted Email URL</span>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[11px] font-semibold text-blue-100/85">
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
                        className="w-full p-2.5 border border-[#4572cc]/70 rounded-xl text-xs font-mono bg-[#041536] text-white placeholder:text-blue-300/50"
                      />
                    </div>

                    {showPasswordInputsForLinkReset && (
                      <div className="space-y-2.5 pt-1 border-t border-white/15">
                        <div className="space-y-1">
                          <label className="block text-[11px] font-bold text-blue-100">
                            New Institutional Password
                          </label>
                          <div className="relative">
                            <input
                              type={showNewPwd ? 'text' : 'password'}
                              required
                              value={newPassword}
                              onChange={(e) => setNewPassword(e.target.value)}
                              placeholder="Create new strong password"
                              className="w-full px-3 py-2 pr-9 border border-[#4572cc]/70 rounded-xl text-xs bg-[#041536] text-white placeholder:text-blue-300/50"
                            />
                            <button
                              type="button"
                              tabIndex={-1}
                              onClick={() => setShowNewPwd(!showNewPwd)}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-blue-200 hover:text-white"
                            >
                              {showNewPwd ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label className="block text-[11px] font-bold text-blue-100">
                            Confirm New Password
                          </label>
                          <input
                            type={showNewPwd ? 'text' : 'password'}
                            required
                            value={confirmNewPassword}
                            onChange={(e) => setConfirmNewPassword(e.target.value)}
                            placeholder="Re-enter new password"
                            className="w-full px-3 py-2 border border-[#4572cc]/70 rounded-xl text-xs bg-[#041536] text-white placeholder:text-blue-300/50"
                          />
                        </div>

                        <div className="flex flex-wrap gap-2">
                          {passwordRules.map((r) => (
                            <span
                              key={r.label}
                              className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                r.ok
                                  ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/50'
                                  : 'bg-white/10 text-blue-200/75'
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
                      className="w-full py-2.5 bg-blue-600 hover:bg-blue-500 disabled:bg-slate-700 disabled:text-slate-400 text-white rounded-full font-bold text-xs shadow transition-all"
                    >
                      {resetLoading
                        ? 'Verifying & Updating…'
                        : showPasswordInputsForLinkReset
                          ? 'Verify Email Link & Update Password'
                          : 'Open Pasted Password Reset Link'}
                    </button>
                  </form>
                </div>
              )}

            </div>
          </div>

          {/* Right Section: Institutional Hero Branding & Feature Indicators */}
          <div className="lg:col-span-4 relative flex flex-col items-center lg:items-start text-center lg:text-left lg:pl-5 mt-1 lg:mt-0 animate-auth-fade-up">
            {/* Mobile & Tablet Campus Light Shadow (Desktop right-side shadow is handled at full-height above) */}
            <div
              aria-hidden="true"
              className="lg:hidden pointer-events-none absolute -inset-x-6 -inset-y-6 -z-10 overflow-hidden"
              style={{
                WebkitMaskImage:
                  'radial-gradient(ellipse 76% 74% at 50% 50%, black 26%, rgba(0, 0, 0, 0.52) 58%, transparent 88%)',
                maskImage:
                  'radial-gradient(ellipse 76% 74% at 50% 50%, black 26%, rgba(0, 0, 0, 0.52) 58%, transparent 88%)',
              }}
            >
              <img
                src="/assets/aistudio/image_9ea0983f.png"
                alt=""
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover object-[50%_28%] opacity-30 brightness-105"
              />
            </div>

            <h2 className="text-2xl sm:text-3xl xl:text-[38px] font-extrabold leading-[1.12] tracking-tight drop-shadow-[0_2px_14px_rgba(0,0,0,0.5)]">
              <span className="block">
                <span className="text-[#4f9cf9]">Your </span>
                <span className="text-white">Campus.</span>
              </span>
              <span className="block text-white">Your Identity.</span>
              <span className="block text-[#FFBE16]">Your Digital Access.</span>
            </h2>

            <span className="w-14 h-1 rounded-full bg-[#FFBE16] my-3" aria-hidden="true" />

            <p className="text-sm sm:text-[15px] font-medium text-blue-100/95 max-w-sm leading-relaxed">
              A smarter and more secure way to manage institutional entry and campus access.
            </p>

            <div className="mt-5 flex items-center justify-center lg:justify-start gap-4 sm:gap-5">
              <div className="group flex flex-col items-center text-center w-20">
                <div className="w-12 h-12 rounded-full border-2 border-[#FFBE16] bg-[#072059]/75 flex items-center justify-center text-[#FFBE16] shadow-[0_0_20px_rgba(255,190,22,0.22)] group-hover:scale-110 group-hover:shadow-[0_0_26px_rgba(255,190,22,0.45)] transition-all duration-200">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <span className="mt-1.5 text-xs font-bold text-white leading-tight">
                  Secure Access
                </span>
              </div>

              <span className="h-12 w-px bg-white/25" aria-hidden="true" />

              <div className="group flex flex-col items-center text-center w-20">
                <div className="w-12 h-12 rounded-full border-2 border-[#FFBE16] bg-[#072059]/75 flex items-center justify-center text-[#FFBE16] shadow-[0_0_20px_rgba(255,190,22,0.22)] group-hover:scale-110 group-hover:shadow-[0_0_26px_rgba(255,190,22,0.45)] transition-all duration-200">
                  <Zap className="w-5 h-5" />
                </div>
                <span className="mt-1.5 text-xs font-bold text-white leading-tight">
                  Quick Login
                </span>
              </div>

              <span className="h-12 w-px bg-white/25" aria-hidden="true" />

              <div className="group flex flex-col items-center text-center w-20">
                <div className="w-12 h-12 rounded-full border-2 border-[#FFBE16] bg-[#072059]/75 flex items-center justify-center text-[#FFBE16] shadow-[0_0_20px_rgba(255,190,22,0.22)] group-hover:scale-110 group-hover:shadow-[0_0_26px_rgba(255,190,22,0.45)] transition-all duration-200">
                  <GraduationCap className="w-5 h-5" />
                </div>
                <span className="mt-1.5 text-xs font-bold text-white leading-tight">
                  Smart Campus
                </span>
              </div>
            </div>
          </div>

          {/* Mobile & Tablet HOD Cabin Photograph (Full uncropped student, HOD, phones & FIRST YEAR HOD nameplate) */}
          <div className="lg:hidden w-full max-w-[425px] mx-auto mt-1">
            <div className="relative h-64 sm:h-72 rounded-2xl overflow-hidden shadow-lg ring-1 ring-blue-400/35">
              <img
                src="/assets/aistudio/image_36aaac1c.png"
                alt="Student and First Year HOD holding digital gate passes in the HOD cabin"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover object-[50%_55%]"
              />
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#041536]/60 via-transparent to-transparent"
              />
            </div>
          </div>
        </div>
      </main>
      </div>

      {/* Institutional Footer Bar with Bottom-Right Creator Attribution */}
      <footer className="relative z-20 w-full shrink-0 bg-[#041536] border-t border-[#FFBE16]/40 px-4 sm:px-8 py-2.5">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 text-xs sm:text-sm">
            <MapPin className="w-4 h-4 text-[#FFBE16] shrink-0" />
            <span className="font-bold text-white">SISTec | Bhopal</span>
            <span className="hidden sm:inline-block h-4 w-px bg-white/30" aria-hidden="true" />
            <span className="italic text-blue-100/95">
              Building Careers... Shaping Tomorrow...
            </span>
          </div>

          <div className="text-center sm:text-right leading-snug">
            <p className="text-sm sm:text-[15px] font-extrabold tracking-wide text-white">
              App Made By
            </p>
            <p className="text-lg sm:text-xl font-black tracking-tight mt-0.5 drop-shadow-[0_1px_10px_rgba(255,190,22,0.28)]">
              <span className="font-mono text-[#FFBE16] mr-1.5">&lt;/&gt;</span>
              <span className="text-[#FFBE16]">Praneet Soni</span>{' '}
              <span className="text-white">&amp;</span>{' '}
              <span className="text-[#FFBE16]">Shubh Rajput</span>
            </p>
            <p className="text-sm sm:text-[15px] font-bold text-sky-100 mt-0.5">
              Data Science and A.I Second Year
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
