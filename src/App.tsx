import { useState, useEffect, useRef } from 'react';
import {
  Clock,
  CheckCircle2,
  User,
  LogOut,
  AlertTriangle,
  X,
  Lock,
} from 'lucide-react';
import { formatIST, getRemainingSeconds } from './utils/date';
import {
  GatePassRequest,
  UserAccount,
  AccountInvite,
  StudentProfile,
  AcademicBatch,
  TGProfile,
  AuditEvent,
  AppNotification,
  ForegroundToastItem,
} from './types';
import { authService, FIXED_HOD_EMAIL } from './services/authService';
import { passService } from './services/passService';
import { batchService } from './services/batchService';
import { auditService } from './services/auditService';
import { notificationService } from './services/notificationService';
import {
  getBrowserPermissionState,
  isBrowserPushSupported,
  isValidSafeInternalPath,
  pushService,
} from './services/pushService';

import { LoginPage } from './pages/LoginPage';
import { CreateRequestModal } from './components/student/CreateRequestModal';
import {
  StudentDashboardShell,
  StudentTab,
} from './components/student/StudentDashboardShell';
import { BatchManagementModal } from './components/hod/BatchManagementModal';
import { HodDashboardShell } from './components/hod/HodDashboardShell';
import { ProfileSetupModal } from './components/auth/ProfileSetupModal';
import { MandatoryPasswordChangeScreen } from './components/auth/MandatoryPasswordChangeScreen';
import { TGOnboardingModal } from './components/auth/TGOnboardingModal';
import { ResetPasswordScreen } from './components/auth/ResetPasswordScreen';
import { NotificationBellInbox } from './components/notifications/NotificationBellInbox';
import { NotificationEnableBanner } from './components/notifications/NotificationEnableBanner';
import { ForegroundToastContainer } from './components/notifications/ForegroundToastContainer';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  // Realtime Firestore data state
  const [requests, setRequests] = useState<GatePassRequest[]>([]);
  const [batches, setBatches] = useState<AcademicBatch[]>([]);
  const [tgs, setTgs] = useState<TGProfile[]>([]);
  const [allUsers, setAllUsers] = useState<UserAccount[]>([]);
  const [allInvites, setAllInvites] = useState<AccountInvite[]>([]);
  const [allStudentProfiles, setAllStudentProfiles] = useState<StudentProfile[]>([]);
  const [allTgProfiles, setAllTgProfiles] = useState<TGProfile[]>([]);
  const [tgStudents, setTgStudents] = useState<StudentProfile[]>([]);
  const [studentProfile, setStudentProfile] = useState<StudentProfile | null>(null);
  const [tgProfile, setTgProfile] = useState<TGProfile | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditEvent[]>([]);
  const [currentTime, setCurrentTime] = useState<string>(formatIST(Date.now()));
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Modal visibility
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isCreateBatchOpen, setIsCreateBatchOpen] = useState(false);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [inspectPassTarget, setInspectPassTarget] = useState<GatePassRequest | null>(null);

  // HOD 20:80 Navigation & Home Sub-tabs
  const [hodSection, setHodSection] = useState<'HOME' | 'AUDIT' | 'STUDENTS' | 'TGS'>('HOME');
  const [hodHomeTab, setHodHomeTab] = useState<'PENDING_APPROVAL' | 'ALL_REQUESTS'>(
    'PENDING_APPROVAL'
  );
  const [searchQuery, setSearchQuery] = useState('');

  // TG / Student tabs
  const [tgTab, setTgTab] = useState<'PENDING' | 'HISTORY' | 'STUDENTS'>('PENDING');
  const [studentTab, setStudentTab] = useState<StudentTab>('ACTIVE_PASS');

  // Notifications & FCM state
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [pushSupported, setPushSupported] = useState(false);
  const [pushPermission, setPushPermission] = useState<NotificationPermission | 'unsupported'>(() =>
    getBrowserPermissionState()
  );
  // Session-only dismissal: always re-appears on every fresh visit / sign-in until user enables notifications
  const [pushBannerDismissed, setPushBannerDismissed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushStatusMessage, setPushStatusMessage] = useState<string | null>(null);
  const [pushActivatedSuccess, setPushActivatedSuccess] = useState(false);
  const [justCompletedProfile, setJustCompletedProfile] = useState(false);
  const [foregroundToasts, setForegroundToasts] = useState<ForegroundToastItem[]>([]);
  const [highlightedRequestId, setHighlightedRequestId] = useState<string | null>(null);
  const pendingDeepLinkRef = useRef<string | null>(
    typeof window !== 'undefined' &&
      window.location.search &&
      !window.location.search.includes('resetPassword') &&
      !window.location.search.includes('recoveryVerify') &&
      !window.location.search.includes('passwordRecoveryVerify') &&
      isValidSafeInternalPath(window.location.pathname + window.location.search)
      ? window.location.pathname + window.location.search
      : null
  );

  // Password reset route (?mode=resetPassword&oobCode=...)
  const [resetOobCode, setResetOobCode] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    const code = params.get('oobCode');
    return mode === 'resetPassword' && code ? code : null;
  });

  // Firebase Email Link password recovery route (?passwordRecoveryVerify=1&challengeId=...&loginId=...&recoveryEmail=...)
  const [pendingPasswordRecovery, setPendingPasswordRecovery] = useState<{
    url: string;
    challengeId: string;
    loginId: string;
    recoveryEmail: string;
  } | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    if (
      params.get('passwordRecoveryVerify') === '1' &&
      authService.isFirebaseEmailVerificationLink(window.location.href)
    ) {
      return {
        url: window.location.href,
        challengeId: (params.get('challengeId') || '').trim(),
        loginId: (params.get('loginId') || '').trim().toLowerCase(),
        recoveryEmail: (params.get('recoveryEmail') || '').trim().toLowerCase(),
      };
    }
    return null;
  });

  // Firebase Email Link onboarding recovery verification route (?recoveryVerify=1&...&oobCode=...)
  const [pendingRecoveryVerify, setPendingRecoveryVerify] = useState<{
    url: string;
    recoveryEmail: string;
    uid: string;
  } | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get('mode') === 'resetPassword' || params.get('passwordRecoveryVerify') === '1') {
      return null;
    }
    if (
      params.get('recoveryVerify') === '1' ||
      authService.isFirebaseEmailVerificationLink(window.location.href)
    ) {
      return {
        url: window.location.href,
        recoveryEmail: (params.get('recoveryEmail') || '').trim().toLowerCase(),
        uid: (params.get('uid') || '').trim(),
      };
    }
    return null;
  });

  const expiringIdsRef = useRef<Set<string>>(new Set());
  const expiryBackoffRef = useRef<Map<string, { attempts: number; nextRetryAt: number }>>(new Map());

  // Strip one-time verification query params from the address bar once captured in memory
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if ((pendingRecoveryVerify || pendingPasswordRecovery) && window.location.search) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [pendingRecoveryVerify, pendingPasswordRecovery]);

  // ── Clock tick ────────────────────────────────────────────────────────────
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(formatIST(Date.now())), 1000);
    return () => clearInterval(timer);
  }, []);

  // ── Firebase Auth listener ────────────────────────────────────────────────
  useEffect(() => {
    const unsub = authService.subscribeAuthState((res) => {
      setCurrentUser(res.user);
      setAuthError(res.error || null);
      setAuthReady(true);

      if (
        res.user &&
        res.user.role === 'STUDENT' &&
        !res.user.mustChangePassword &&
        !res.user.profileCompleted
      ) {
        setIsProfileModalOpen(true);
      }
    });
    return () => unsub();
  }, []);

  // ── Realtime Firestore listeners (attached ONLY when authenticated) ───────
  useEffect(() => {
    if (!authReady || !currentUser) {
      setRequests([]);
      setBatches([]);
      setTgs([]);
      setAllUsers([]);
      setAllInvites([]);
      setAllStudentProfiles([]);
      setAllTgProfiles([]);
      setTgStudents([]);
      setStudentProfile(null);
      setTgProfile(null);
      setAuditLogs([]);
      setNotifications([]);
      setInspectPassTarget(null);
      setHighlightedRequestId(null);
      setHodSection('HOME');
      setTgTab('PENDING');
      setStudentTab('ACTIVE_PASS');
      return;
    }

    const unsubs: Array<() => void> = [];

    unsubs.push(batchService.subscribeBatches(setBatches));
    unsubs.push(authService.subscribeTGDirectory(setTgs));

    // Only attach operational gate-pass listeners once password change & onboarding complete (HOD is pre-completed)
    const isOperational =
      currentUser.role === 'HOD' ||
      (!currentUser.mustChangePassword && currentUser.profileCompleted);

    if (isOperational) {
      unsubs.push(passService.subscribeRequests(currentUser.uid, currentUser.role, setRequests));
      unsubs.push(auditService.subscribeAuditLogs(currentUser.uid, currentUser.role, setAuditLogs));
      unsubs.push(notificationService.subscribeMyNotifications(currentUser.uid, setNotifications));
    } else {
      setNotifications([]);
    }

    if (currentUser.role === 'STUDENT') {
      unsubs.push(authService.subscribeStudentProfile(currentUser.uid, setStudentProfile));
    }
    if (currentUser.role === 'TG') {
      unsubs.push(authService.subscribeTGProfile(currentUser.uid, setTgProfile));
      if (isOperational) {
        unsubs.push(authService.subscribeStudentsForTG(currentUser.uid, setTgStudents));
      }
    }
    if (currentUser.role === 'HOD') {
      unsubs.push(authService.subscribeAllUsersForHOD(setAllUsers));
      unsubs.push(authService.subscribeAllInvitesForHOD(setAllInvites));
      unsubs.push(authService.subscribeAllStudentProfilesForHOD(setAllStudentProfiles));
      unsubs.push(authService.subscribeAllTGProfilesForHOD(setAllTgProfiles));
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [
    authReady,
    currentUser?.uid,
    currentUser?.role,
    currentUser?.mustChangePassword,
    currentUser?.profileCompleted,
  ]);

  // ── FCM Push Sync (Silent only when already granted), Foreground Listener & SW Clicks ──
  const navigateNotificationUrl = (safeUrl: string) => {
    if (!currentUser || !isValidSafeInternalPath(safeUrl)) return;
    try {
      const parsed = new URL(safeUrl, window.location.origin);
      const section = parsed.searchParams.get('section');
      const tab = parsed.searchParams.get('tab');
      const reqId = parsed.searchParams.get('requestId');

      if (reqId) {
        setHighlightedRequestId(reqId);
      }

      if (currentUser.role === 'HOD') {
        if (section === 'HOME' || !section) setHodSection('HOME');
        if (tab === 'ALL_REQUESTS') setHodHomeTab('ALL_REQUESTS');
        else setHodHomeTab('PENDING_APPROVAL');
        if (reqId) {
          const match = requests.find((r) => r.id === reqId && r.status === 'PENDING_HOD');
          if (match) setInspectPassTarget(match);
        }
      } else if (currentUser.role === 'TG') {
        if (section === 'HISTORY') setTgTab('HISTORY');
        else setTgTab('PENDING');
      } else if (currentUser.role === 'STUDENT') {
        if (tab === 'MY_REQUESTS') setStudentTab('MY_REQUESTS');
        else if (tab === 'PROFILE') setStudentTab('PROFILE');
        else setStudentTab('ACTIVE_PASS');
      }
    } catch {
      // Ignore malformed path
    }
  };

  useEffect(() => {
    if (!authReady || !currentUser) {
      setForegroundToasts([]);
      setPushStatusMessage(null);
      return;
    }

    const isOperational =
      currentUser.role === 'HOD' ||
      (!currentUser.mustChangePassword && currentUser.profileCompleted);
    if (!isOperational) return;

    let cancelled = false;
    let unsubForeground: (() => void) | null = null;

    const initPush = async () => {
      const supported = await isBrowserPushSupported();
      const perm = getBrowserPermissionState();

      if (cancelled) return;
      setPushSupported(supported);
      setPushPermission(perm);
      // Always show prompt on every visit after signing in if notifications are not yet enabled
      setPushBannerDismissed(false);

      // Silent automatic registration ONLY if user already granted permission previously
      if (supported && perm === 'granted') {
        const res = await pushService.syncDevicePushToken({ requestPermission: false });
        if (!cancelled) {
          setPushPermission(getBrowserPermissionState());
          if (!res.ok && res.message) {
            setPushStatusMessage(res.message);
          } else if (res.ok) {
            setPushStatusMessage(null);
          }
        }
      }

      if (supported) {
        unsubForeground = await pushService.subscribeForegroundMessages((toast) => {
          if (cancelled) return;
          setForegroundToasts((prev) => {
            if (prev.some((t) => t.id === toast.id)) return prev;
            return [toast, ...prev].slice(0, 3);
          });
          setTimeout(() => {
            setForegroundToasts((prev) => prev.filter((t) => t.id !== toast.id));
          }, 8000);
        });
      }
    };

    void initPush();

    const handleSwMessage = (event: MessageEvent) => {
      const payload = event.data as
        | { type?: string; url?: string; notificationId?: string }
        | undefined;
      if (payload?.type === 'GATEPASS_NOTIFICATION_CLICK' && payload.url) {
        if (payload.notificationId) {
          void notificationService.markAsRead(payload.notificationId);
        }
        navigateNotificationUrl(payload.url);
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    return () => {
      cancelled = true;
      if (unsubForeground) unsubForeground();
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [
    authReady,
    currentUser?.uid,
    currentUser?.role,
    currentUser?.mustChangePassword,
    currentUser?.profileCompleted,
  ]);

  // Apply initial URL deep-link once requests and user are loaded
  useEffect(() => {
    if (!currentUser || !pendingDeepLinkRef.current) return;
    const isOperational =
      currentUser.role === 'HOD' ||
      (!currentUser.mustChangePassword && currentUser.profileCompleted);
    if (!isOperational) return;

    const targetUrl = pendingDeepLinkRef.current;
    pendingDeepLinkRef.current = null;
    navigateNotificationUrl(targetUrl);
    if (typeof window !== 'undefined' && window.location.search) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [currentUser, requests]);

  const handleEnablePushNotifications = async () => {
    if (!currentUser) return;
    setPushBusy(true);
    setPushStatusMessage(null);
    setPushActivatedSuccess(false);
    try {
      const res = await pushService.syncDevicePushToken({ requestPermission: true });
      setPushPermission(getBrowserPermissionState());
      if (res.ok) {
        setPushBannerDismissed(true);
        setJustCompletedProfile(false);
        setPushActivatedSuccess(true);
        setPushStatusMessage(
          'Browser push notifications successfully activated for this device.'
        );
      } else if (res.message) {
        setPushBannerDismissed(false);
        setPushStatusMessage(res.message);
      }
    } finally {
      setPushBusy(false);
    }
  };

  const handleDismissPushBanner = () => {
    // Dismiss only for the current page session — will pop up again on next sign-in / visit
    setPushBannerDismissed(true);
    setJustCompletedProfile(false);
  };

  // ── Auto-expire active passes after 30 minutes (server-validated) ─────────
  useEffect(() => {
    if (!currentUser || requests.length === 0) return;

    const checkExpiry = async () => {
      const now = Date.now();
      for (const req of requests) {
        const backoff = expiryBackoffRef.current.get(req.id);
        if (backoff && (backoff.attempts >= 3 || now < backoff.nextRetryAt)) {
          continue;
        }
        if (
          req.status === 'APPROVED_ACTIVE' &&
          req.expiresAt &&
          now >= req.expiresAt + 5000 &&
          !expiringIdsRef.current.has(req.id)
        ) {
          expiringIdsRef.current.add(req.id);
          try {
            await passService.expirePass(
              req.id,
              req.studentUid,
              currentUser.uid,
              currentUser.role,
              currentUser.displayName
            );
            expiryBackoffRef.current.delete(req.id);
          } catch {
            // Back off 60s if server clock hasn't crossed 30m yet (e.g. client clock skew)
            const prevAttempts = backoff?.attempts ?? 0;
            expiryBackoffRef.current.set(req.id, {
              attempts: prevAttempts + 1,
              nextRetryAt: Date.now() + 60_000,
            });
            expiringIdsRef.current.delete(req.id);
          }
        }
      }
    };

    const interval = setInterval(checkExpiry, 3000);
    return () => clearInterval(interval);
  }, [requests, currentUser]);

  // ── Auth handlers ────────────────────────────────────────────────────────
  const handleLoginSuccess = (user: UserAccount) => {
    setCurrentUser(user);
    setAuthError(null);
    if (user.role === 'STUDENT' && !user.mustChangePassword && !user.profileCompleted) {
      setIsProfileModalOpen(true);
    }
  };

  const handleLogout = async () => {
    await authService.logout();
    setCurrentUser(null);
    setPushActivatedSuccess(false);
    setJustCompletedProfile(false);
    setPushBannerDismissed(false);
  };

  // ── TG / HOD actions ─────────────────────────────────────────────────────
  const handleTgApprove = async (req: GatePassRequest) => {
    if (!currentUser) return;
    setActionError(null);
    setBusyId(req.id);
    try {
      await passService.tgApprove(
        req.id,
        req.studentUid,
        currentUser.uid,
        currentUser.displayName,
        req.studentName
      );
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to approve request.');
    } finally {
      setBusyId(null);
    }
  };

  const handleHodApprove = async (req: GatePassRequest) => {
    if (!currentUser) return;
    setActionError(null);
    setBusyId(req.id);
    try {
      await passService.hodApprove(
        req.id,
        req.studentUid,
        currentUser.uid,
        currentUser.displayName,
        req.studentName
      );
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to finalize gate pass approval.');
    } finally {
      setBusyId(null);
    }
  };

  // ── Loading & Auth Pipeline Gates (Non-Bypassable) ───────────────────────
  // Dedicated Password Reset Link Handler (prioritized before auth gate)
  if (resetOobCode) {
    return (
      <ResetPasswordScreen
        oobCode={resetOobCode}
        onBackToLogin={() => {
          setResetOobCode(null);
          if (typeof window !== 'undefined') {
            window.history.replaceState({}, '', window.location.pathname);
          }
        }}
      />
    );
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-900 text-white flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <div className="w-10 h-10 border-4 border-yellow-400 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-xs text-slate-300 font-semibold tracking-wide">
            Connecting to SISTec Digital Gate Pass…
          </p>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <LoginPage
        onLoginSuccess={handleLoginSuccess}
        initialError={authError}
        initialPasswordRecovery={pendingPasswordRecovery}
        onClearPasswordRecovery={() => setPendingPasswordRecovery(null)}
        onOpenResetOobCode={(code) => setResetOobCode(code)}
      />
    );
  }

  // Gate 1: Mandatory First-Login Password Change (applies to BOTH Students and TGs)
  if (currentUser.mustChangePassword && currentUser.role !== 'HOD') {
    return (
      <MandatoryPasswordChangeScreen
        currentUser={currentUser}
        onLogout={handleLogout}
        onPasswordChanged={() => {
          setCurrentUser((prev) =>
            prev ? { ...prev, mustChangePassword: false } : prev
          );
          if (currentUser.role === 'STUDENT' && !currentUser.profileCompleted) {
            setIsProfileModalOpen(true);
          }
        }}
      />
    );
  }

  const activeRecoveryVerify =
    pendingRecoveryVerify &&
    (!pendingRecoveryVerify.uid || pendingRecoveryVerify.uid === currentUser.uid)
      ? pendingRecoveryVerify
      : null;

  // Gate 2A: Mandatory TG Profile Onboarding
  if (currentUser.role === 'TG' && !currentUser.profileCompleted) {
    return (
      <TGOnboardingModal
        isOpen={true}
        currentUser={currentUser}
        existingProfile={tgProfile}
        initialVerificationUrl={activeRecoveryVerify?.url || null}
        initialVerificationEmail={activeRecoveryVerify?.recoveryEmail || null}
        onLogout={handleLogout}
        onComplete={() => {
          setPendingRecoveryVerify(null);
          setJustCompletedProfile(true);
          setPushBannerDismissed(false);
          setPushActivatedSuccess(false);
          setCurrentUser((prev) =>
            prev
              ? { ...prev, profileCompleted: true, recoveryEmailVerified: true }
              : prev
          );
        }}
      />
    );
  }

  // Gate 2B: Mandatory Student Profile & Live Photo Onboarding
  if (currentUser.role === 'STUDENT' && !currentUser.profileCompleted) {
    return (
      <ProfileSetupModal
        isOpen={true}
        currentUser={currentUser}
        existingProfile={studentProfile}
        batches={batches}
        tgs={tgs}
        initialVerificationUrl={activeRecoveryVerify?.url || null}
        initialVerificationEmail={activeRecoveryVerify?.recoveryEmail || null}
        onLogout={handleLogout}
        onComplete={() => {
          setPendingRecoveryVerify(null);
          setIsProfileModalOpen(false);
          setJustCompletedProfile(true);
          setPushBannerDismissed(false);
          setPushActivatedSuccess(false);
          setCurrentUser((prev) =>
            prev
              ? { ...prev, profileCompleted: true, recoveryEmailVerified: true }
              : prev
          );
        }}
      />
    );
  }

  const effectiveStudentProfile: StudentProfile = studentProfile || {
    uid: currentUser.uid,
    loginId: currentUser.loginId,
    fullName: currentUser.displayName,
    contactNumber: '—',
    branch: 'Profile Setup Required',
    batchId: batches[0]?.id || '',
    batchName: batches[0]?.name || '—',
    assignedTgUid: tgs[0]?.uid || '',
    assignedTgName: tgs[0]?.fullName || 'Not Assigned',
    parentContact: '—',
    photoUrl: '/assets/gatepass-reference.jpg',
    photoPath: '',
    recoveryEmail: currentUser.recoveryEmail || '',
    recoveryEmailVerified: Boolean(currentUser.recoveryEmailVerified),
    profileCompletedAt: currentUser.createdAt,
    createdAt: currentUser.createdAt,
  };

  const studentRequests = requests.filter((r) => r.studentUid === currentUser.uid);
  const activeStudentPass = studentRequests.find(
    (r) =>
      r.status === 'APPROVED_ACTIVE' &&
      (!r.expiresAt || getRemainingSeconds(r.expiresAt) > 0)
  );
  const latestStudentRequest = studentRequests[0];

  const tgPendingRequests = requests.filter(
    (r) => r.status === 'PENDING_TG' && r.tgUid === currentUser.uid
  );
  const tgHistoryRequests = requests.filter(
    (r) => r.tgDecidedAt && r.tgUid === currentUser.uid
  );

  // HOD KPIs
  const totalStudents = allUsers.filter((u) => u.role === 'STUDENT').length;
  const totalTGs = allUsers.filter((u) => u.role === 'TG' && u.accountStatus === 'ACTIVE').length;
  const pendingTgRequests = requests.filter((r) => r.status === 'PENDING_TG');
  const pendingHodRequests = requests.filter((r) => r.status === 'PENDING_HOD');
  const pendingTgCount = pendingTgRequests.length;
  const pendingHodCount = pendingHodRequests.length;
  const approvedTodayCount = requests.filter(
    (r) => r.status === 'APPROVED_ACTIVE' || r.hodDecision === 'APPROVED'
  ).length;
  const expiredOrPastCount = requests.filter((r) => r.status === 'EXPIRED').length;
  const staleHodUsers = allUsers.filter(
    (u) => u.role === 'HOD' && u.loginId.toLowerCase() !== FIXED_HOD_EMAIL
  );

  const renderNotificationBanner = () => (
    <NotificationEnableBanner
      permission={pushPermission}
      supported={pushSupported}
      dismissed={pushBannerDismissed}
      busy={pushBusy}
      justActivated={pushActivatedSuccess}
      justCompletedProfile={justCompletedProfile}
      statusMessage={pushStatusMessage}
      onEnable={handleEnablePushNotifications}
      onDismiss={handleDismissPushBanner}
      onDismissSuccess={() => setPushActivatedSuccess(false)}
    />
  );

  const renderNotificationBell = (variant: 'dark' | 'light') => (
    <NotificationBellInbox
      notifications={notifications}
      onMarkRead={(id) => void notificationService.markAsRead(id)}
      onMarkAllRead={() => void notificationService.markAllAsRead(notifications)}
      onNavigateUrl={(safeUrl) => navigateNotificationUrl(safeUrl)}
      pushPermission={pushPermission}
      pushStatusMessage={pushStatusMessage}
      pushBusy={pushBusy}
      onRequestEnablePush={handleEnablePushNotifications}
      variant={variant}
    />
  );

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans selection:bg-blue-600 selection:text-white">
      {currentUser.role === 'HOD' ? (
        <HodDashboardShell
          currentUser={currentUser}
          currentTime={currentTime}
          actionError={actionError}
          onDismissActionError={() => setActionError(null)}
          onLogout={handleLogout}
          hodSection={hodSection}
          onChangeHodSection={setHodSection}
          hodHomeTab={hodHomeTab}
          onChangeHodHomeTab={setHodHomeTab}
          onOpenCreateBatch={() => setIsCreateBatchOpen(true)}
          searchQuery={searchQuery}
          onChangeSearchQuery={setSearchQuery}
          staleHodUsers={staleHodUsers}
          totalStudents={totalStudents}
          totalTGs={totalTGs}
          pendingTgCount={pendingTgCount}
          pendingHodCount={pendingHodCount}
          approvedTodayCount={approvedTodayCount}
          expiredOrPastCount={expiredOrPastCount}
          pendingHodRequests={pendingHodRequests}
          pendingTgRequests={pendingTgRequests}
          busyId={busyId}
          onInspectPass={setInspectPassTarget}
          onHodApprove={handleHodApprove}
          batches={batches}
          allUsers={allUsers}
          allInvites={allInvites}
          allStudentProfiles={allStudentProfiles}
          allTgProfiles={allTgProfiles}
          tgs={tgs}
          auditLogs={auditLogs}
          notificationBell={renderNotificationBell('light')}
          notificationBanner={renderNotificationBanner()}
        />
      ) : currentUser.role === 'STUDENT' ? (
        <StudentDashboardShell
          currentUser={currentUser}
          currentTime={currentTime}
          actionError={actionError}
          onDismissActionError={() => setActionError(null)}
          onLogout={handleLogout}
          studentProfile={studentProfile}
          effectiveStudentProfile={effectiveStudentProfile}
          studentRequests={studentRequests}
          activeStudentPass={activeStudentPass}
          latestStudentRequest={latestStudentRequest}
          studentTab={studentTab}
          onChangeStudentTab={setStudentTab}
          onOpenSetupProfile={() => setIsProfileModalOpen(true)}
          onOpenCreateRequest={() => setIsCreateOpen(true)}
          notificationBell={renderNotificationBell('dark')}
          notificationBanner={renderNotificationBanner()}
        />
      ) : (
        <>
          {/* ── Top Navigation Header (TG) ── */}
          <header className="bg-slate-900 text-white border-b border-slate-800 shadow-md sticky top-0 z-40 no-print">
            <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              {/* Logo & College */}
              <div className="flex items-center space-x-3">
                <img
                  src="/assets/sistec-logo.png"
                  alt="SISTec Logo"
                  className="h-10 w-auto bg-white p-0.5 rounded shadow"
                  onError={(e) => {
                    (e.target as HTMLElement).style.display = 'none';
                  }}
                />
                <div>
                  <div className="font-extrabold tracking-tight text-base sm:text-lg text-white leading-tight flex items-center gap-1.5">
                    <span>SISTec</span>
                    <span className="text-yellow-400 font-semibold text-xs sm:text-sm">
                      Digital Gate Pass
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-300 hidden sm:block">
                    Sagar Institute of Science &amp; Technology, Bhopal
                  </p>
                </div>
              </div>

              {/* IST clock + user pill + bell + logout */}
              <div className="flex items-center gap-3">
                <div className="hidden lg:flex items-center text-xs text-slate-300 bg-slate-800/80 px-3 py-1.5 rounded-lg border border-slate-700">
                  <Clock className="w-3.5 h-3.5 mr-1.5 text-yellow-400" />
                  <span>IST: {currentTime}</span>
                </div>

                <div className="flex items-center gap-2 bg-slate-800 px-3 py-1 rounded-xl border border-slate-700 text-xs">
                  <User className="w-3.5 h-3.5 text-slate-300" />
                  <span className="font-medium text-slate-200">{currentUser.displayName}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold ${
                      currentUser.role === 'TG'
                        ? 'bg-blue-600 text-white'
                        : 'bg-emerald-600 text-white'
                    }`}
                  >
                    {currentUser.role}
                  </span>
                </div>

                {renderNotificationBell('dark')}

                <button
                  onClick={handleLogout}
                  title="Sign out"
                  className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-rose-400 transition-colors px-2 py-1.5 rounded-lg hover:bg-slate-800"
                >
                  <LogOut className="w-4 h-4" />
                  <span className="hidden sm:inline">Sign out</span>
                </button>
              </div>
            </div>
          </header>

          {/* ── Main Content (TG) ── */}
          <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 pb-20 sm:pb-8 space-y-4">
            {renderNotificationBanner()}
            {actionError && (
              <div className="mb-4 p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center justify-between gap-2 no-print">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 flex-shrink-0" />
                  <span>{actionError}</span>
                </div>
                <button onClick={() => setActionError(null)} className="text-rose-500 hover:text-rose-700">
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {currentUser.role === 'TG' && (
          <div className="max-w-xl mx-auto space-y-5">
            {/* TG Profile Card */}
            <div className="bg-white p-4 rounded-2xl shadow-sm border border-slate-200">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 bg-blue-100 rounded-xl text-blue-700 flex items-center justify-center font-bold text-lg">
                  {currentUser.displayName.charAt(0)}
                </div>
                <div>
                  <h2 className="font-bold text-slate-900 text-base">
                    {currentUser.displayName}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Teacher Guardian • SISTec First Year Department
                  </p>
                  <p className="text-[11px] text-blue-700 font-mono mt-0.5">
                    {currentUser.loginId}
                  </p>
                </div>
                <div className="ml-auto flex flex-col items-end gap-1 shrink-0">
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-lg">
                    <Lock className="w-3 h-3" />
                    <span>Profile Locked</span>
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {currentUser.recoveryEmailVerified
                      ? 'Recovery Email Verified'
                      : 'Legacy Record'}
                  </span>
                </div>
              </div>
            </div>

            {/* TG Nav Tabs */}
            <div className="flex bg-slate-200/80 p-1 rounded-xl text-xs font-bold text-slate-600">
              <button
                onClick={() => setTgTab('PENDING')}
                className={`flex-1 py-2 rounded-lg transition-all ${
                  tgTab === 'PENDING'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'hover:text-slate-900'
                }`}
              >
                Pending ({tgPendingRequests.length})
              </button>
              <button
                onClick={() => setTgTab('HISTORY')}
                className={`flex-1 py-2 rounded-lg transition-all ${
                  tgTab === 'HISTORY'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'hover:text-slate-900'
                }`}
              >
                History ({tgHistoryRequests.length})
              </button>
              <button
                onClick={() => setTgTab('STUDENTS')}
                className={`flex-1 py-2 rounded-lg transition-all ${
                  tgTab === 'STUDENTS'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'hover:text-slate-900'
                }`}
              >
                Students ({tgStudents.length})
              </button>
            </div>

            {/* PENDING queue */}
            {tgTab === 'PENDING' && (
              <div className="space-y-4">
                {tgPendingRequests.length === 0 ? (
                  <div className="bg-white rounded-2xl p-8 border border-slate-200 text-center text-xs text-slate-400 space-y-2">
                    <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                    <p className="font-semibold text-slate-700">
                      All pending requests are resolved!
                    </p>
                    <p>New student submissions assigned to you will appear here in real-time.</p>
                  </div>
                ) : (
                  tgPendingRequests.map((req) => (
                    <div
                      key={req.id}
                      className={`bg-white rounded-2xl p-5 border shadow-sm space-y-4 transition-all ${
                        highlightedRequestId === req.id
                          ? 'border-[#1768eb] ring-2 ring-[#1768eb]/25'
                          : 'border-slate-200'
                      }`}
                    >
                      <div className="flex items-start gap-4">
                        <div className="w-16 h-20 bg-slate-100 rounded-xl border border-slate-300 overflow-hidden flex-shrink-0">
                          <img
                            src={req.photoUrl}
                            alt="Student"
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="flex-1 text-xs space-y-1">
                          <div className="flex justify-between items-start">
                            <h4 className="font-bold text-slate-900 text-sm">{req.studentName}</h4>
                            <span className="font-mono text-[11px] text-slate-400">
                              {req.gatePassNo}
                            </span>
                          </div>
                          <p className="text-slate-600">
                            {req.branch} • {req.academicBatch}
                          </p>
                          <p className="text-slate-500">
                            Parent Contact:{' '}
                            <span className="font-mono">{req.parentContact}</span>
                          </p>
                          <div className="pt-1">
                            <span className="text-slate-400">Reason: </span>
                            <strong className="text-indigo-900">{req.reason}</strong>
                          </div>
                          <div className="text-[10px] text-slate-400 pt-1">
                            Submitted: {formatIST(req.createdAt)}
                          </div>
                        </div>
                      </div>
                      <div className="pt-2 border-t border-slate-100">
                        <button
                          disabled={busyId === req.id}
                          onClick={() => handleTgApprove(req)}
                          className="w-full py-2.5 px-4 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow transition-all disabled:opacity-50"
                        >
                          {busyId === req.id ? 'Processing…' : 'Approve to HOD'}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* HISTORY */}
            {tgTab === 'HISTORY' && (
              <div className="space-y-3">
                {tgHistoryRequests.length === 0 ? (
                  <div className="p-6 bg-white rounded-2xl border border-slate-200 text-center text-xs text-slate-400">
                    No past decisions recorded yet.
                  </div>
                ) : (
                  tgHistoryRequests.map((req) => (
                    <div
                      key={req.id}
                      className="bg-white p-4 rounded-xl border border-slate-200 text-xs space-y-1"
                    >
                      <div className="flex justify-between">
                        <span className="font-bold text-slate-800">
                          {req.studentName} ({req.gatePassNo})
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                            req.tgDecision === 'APPROVED'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-800'
                          }`}
                        >
                          {req.tgDecision}
                        </span>
                      </div>
                      <p className="text-slate-500">Reason: {req.reason}</p>
                      <p className="text-[11px] text-slate-400">
                        Decided on: {formatIST(req.tgDecidedAt)}
                      </p>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* ASSIGNED STUDENTS */}
            {tgTab === 'STUDENTS' && (
              <div className="space-y-3">
                {tgStudents.length === 0 ? (
                  <div className="p-6 bg-white rounded-2xl border border-slate-200 text-center text-xs text-slate-400">
                    No students have selected you as their Teacher Guardian yet.
                  </div>
                ) : (
                  tgStudents.map((s) => (
                    <div
                      key={s.uid}
                      className="bg-white p-4 rounded-xl border border-slate-200 flex items-center gap-3 text-xs"
                    >
                      <img
                        src={s.photoUrl}
                        alt={s.fullName}
                        className="w-12 h-14 object-cover rounded-lg border border-slate-200"
                      />
                      <div>
                        <p className="font-bold text-slate-900 text-sm">{s.fullName}</p>
                        <p className="text-slate-500">
                          {s.branch} • {s.batchName}
                        </p>
                        <p className="text-slate-400 font-mono">
                          Student: {s.contactNumber} • Parent: {s.parentContact}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}

          </main>
        </>
      )}

      {/* ── MODALS ── */}
      <CreateRequestModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        studentProfile={effectiveStudentProfile}
        onRequestCreated={() => {}}
      />
      <BatchManagementModal
        isOpen={isCreateBatchOpen}
        onClose={() => setIsCreateBatchOpen(false)}
        batches={batches}
        hodUid={currentUser.uid}
        hodName={currentUser.displayName}
      />
      <ProfileSetupModal
        isOpen={isProfileModalOpen && !currentUser.profileCompleted}
        onClose={() => setIsProfileModalOpen(false)}
        currentUser={currentUser}
        existingProfile={studentProfile}
        batches={batches}
        tgs={tgs}
        initialVerificationUrl={activeRecoveryVerify?.url || null}
        initialVerificationEmail={activeRecoveryVerify?.recoveryEmail || null}
        onComplete={() => {
          setPendingRecoveryVerify(null);
          setIsProfileModalOpen(false);
          setJustCompletedProfile(true);
          setPushBannerDismissed(false);
          setPushActivatedSuccess(false);
          setCurrentUser((prev) =>
            prev ? { ...prev, profileCompleted: true, recoveryEmailVerified: true } : prev
          );
        }}
      />

      {/* HOD Pass Inspection & Approval Modal (Approve-Only) */}
      {inspectPassTarget && currentUser.role === 'HOD' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-200 my-6">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">Gate Pass Request Inspection</h3>
                <p className="text-xs text-yellow-400 font-mono">{inspectPassTarget.gatePassNo}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectPassTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 text-xs">
              <div className="flex items-start gap-4">
                <div className="w-24 h-28 bg-slate-100 rounded-xl border border-slate-300 overflow-hidden shrink-0">
                  <img
                    src={inspectPassTarget.photoUrl}
                    alt={inspectPassTarget.studentName}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="space-y-1.5 flex-1">
                  <div className="text-base font-bold text-slate-900">
                    {inspectPassTarget.studentName}
                  </div>
                  <div className="text-slate-600">{inspectPassTarget.branch}</div>
                  <div className="text-slate-500 font-mono">
                    Batch: {inspectPassTarget.academicBatch}
                  </div>
                  <div className="text-slate-500 font-mono">
                    ID: {inspectPassTarget.studentLoginId}
                  </div>
                  <div className="text-slate-600 font-mono">
                    Parent Contact: {inspectPassTarget.parentContact}
                  </div>
                </div>
              </div>

              <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                <div>
                  <span className="text-[10px] font-bold uppercase text-slate-400 block">
                    Reason for Leaving Campus
                  </span>
                  <span className="font-semibold text-slate-900 text-sm">
                    {inspectPassTarget.reason}
                  </span>
                </div>
                <div className="pt-2 border-t border-slate-200 grid grid-cols-2 gap-2 text-[11px] text-slate-600">
                  <div>
                    <span className="text-slate-400 block">Submitted</span>
                    <span className="font-mono">{formatIST(inspectPassTarget.createdAt)}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">TG Approved ({inspectPassTarget.tgName})</span>
                    <span className="font-mono text-emerald-700 font-semibold">
                      {formatIST(inspectPassTarget.tgDecidedAt)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setInspectPassTarget(null)}
                  className="px-4 py-2.5 border border-slate-300 rounded-xl font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={busyId === inspectPassTarget.id}
                  onClick={async () => {
                    const target = inspectPassTarget;
                    await handleHodApprove(target);
                    setInspectPassTarget(null);
                  }}
                  className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow transition-all disabled:opacity-50"
                >
                  {busyId === inspectPassTarget.id
                    ? 'Activating Pass…'
                    : 'Approve & Activate Pass (30m)'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Foreground In-App Push Toast Alerts */}
      <ForegroundToastContainer
        toasts={foregroundToasts}
        onDismiss={(id) =>
          setForegroundToasts((prev) => prev.filter((t) => t.id !== id))
        }
        onAction={(toast) => {
          if (toast.notificationId) {
            void notificationService.markAsRead(toast.notificationId);
          }
          navigateNotificationUrl(toast.safeInternalUrl);
          setForegroundToasts((prev) => prev.filter((t) => t.id !== toast.id));
        }}
      />
    </div>
  );
}
