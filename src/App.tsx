import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { doc, getDoc, type QueryDocumentSnapshot, type DocumentData } from 'firebase/firestore';
import {
  clearResourceExhausted,
  db,
  isResourceExhaustedActive,
  subscribeResourceExhausted,
} from './firebase';
import { formatIST } from './utils/date';
import {
  getEstimatedServerNow,
  hasSyncedServerClock,
  isServerClockStale,
  subscribeServerClockSync,
  syncServerTimeOffset,
} from './utils/serverTime';
import { getHodRequestDisplayStatus } from './utils/historyFilters';
import { formatUserErrorMessage } from './utils/errorMessage';
import {
  GatePassRequest,
  HodRefreshTarget,
  UserAccount,
  StudentProfile,
  AcademicBatch,
  TGProfile,
  AppNotification,
  ForegroundToastItem,
} from './types';
import { authService } from './services/authService';
import {
  passService,
  PASS_VALIDITY_MS,
  getNextExpiryTriggerDelayMs,
  getRoleExpiryStaggerMs,
  isPassLogicallyExpired,
} from './services/passService';
import { batchService } from './services/batchService';
import { notificationService } from './services/notificationService';
import {
  getBrowserPermissionState,
  isBrowserPushSupported,
  isValidSafeInternalPath,
  pushService,
} from './services/pushService';
import {
  pendingRequestAlertService,
  PendingRequestAlertSnapshot,
} from './services/pendingRequestAlertService';
import {
  cacheInvalidationService,
  crossTabSyncService,
  firestoreCacheService,
  listenerManager,
  type SerializableQueryCursor,
  type StreamSyncMetadata,
} from './services/cache';
import { StudentPhoto } from './components/common/StudentPhoto';

import { LoginPage } from './pages/LoginPage';
import { CreateRequestModal } from './components/student/CreateRequestModal';
import {
  StudentDashboardShell,
  StudentTab,
} from './components/student/StudentDashboardShell';
import { BatchManagementModal } from './components/hod/BatchManagementModal';
import { HodDashboardShell, HodSection } from './components/hod/HodDashboardShell';
import { HodProfileEditModal } from './components/hod/HodProfileEditModal';
import { TgDashboardShell, TgSection } from './components/tg/TgDashboardShell';
import { GuardDashboardShell } from './components/guard/GuardDashboardShell';
import { ProfileSetupModal } from './components/auth/ProfileSetupModal';
import { MandatoryPasswordChangeScreen } from './components/auth/MandatoryPasswordChangeScreen';
import { TGOnboardingModal } from './components/auth/TGOnboardingModal';
import { ResetPasswordScreen } from './components/auth/ResetPasswordScreen';
import { NotificationBellInbox } from './components/notifications/NotificationBellInbox';
import { NotificationEnableBanner } from './components/notifications/NotificationEnableBanner';
import { PendingSoundAlertControl } from './components/notifications/PendingSoundAlertControl';
import { ForegroundToastContainer } from './components/notifications/ForegroundToastContainer';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  // Realtime Firestore data state
  const [requests, setRequests] = useState<GatePassRequest[]>([]);
  const [batches, setBatches] = useState<AcademicBatch[]>([]);
  const [tgs, setTgs] = useState<TGProfile[]>([]);
  const [hodCounts, setHodCounts] = useState<{ totalStudents: number; totalTGs: number }>({
    totalStudents: 0,
    totalTGs: 0,
  });
  const [staleHodUsers, setStaleHodUsers] = useState<UserAccount[]>([]);
  const [tgStudents, setTgStudents] = useState<StudentProfile[]>([]);
  const [tgStudentCount, setTgStudentCount] = useState<number>(0);
  const [studentProfile, setStudentProfile] = useState<StudentProfile | null>(null);
  const [tgProfile, setTgProfile] = useState<TGProfile | null>(null);
  const [extraHistoryRequests, setExtraHistoryRequests] = useState<GatePassRequest[]>([]);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [loadingMoreHistory, setLoadingMoreHistory] = useState(false);
  const historyCursorRef = useRef<QueryDocumentSnapshot<DocumentData> | SerializableQueryCursor | null>(null);
  const hodRefreshPendingTargetsRef = useRef<Set<HodRefreshTarget>>(new Set());
  const hodRefreshDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hodRefreshResolversRef = useRef<Array<() => void>>([]);
  const hodStaleSweepDoneUidRef = useRef<string | null>(null);
  const storagePersistRequestedUidRef = useRef<string | null>(null);

  const [resourceExhaustedBanner, setResourceExhaustedBanner] = useState(false);
  const [listenerEpoch, setListenerEpoch] = useState(0);
  const [syncMeta, setSyncMeta] = useState<StreamSyncMetadata>(() =>
    listenerManager.getAggregateSyncMeta()
  );

  const [isTabVisible, setIsTabVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );
  const [serverNowMs, setServerNowMs] = useState<number>(() => getEstimatedServerNow());
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Modal visibility
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isCreateBatchOpen, setIsCreateBatchOpen] = useState(false);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [inspectPassTarget, setInspectPassTarget] = useState<GatePassRequest | null>(null);

  // HOD Navigation & Home Sub-tabs
  const [hodSection, setHodSection] = useState<HodSection>('HOME');
  const [hodHomeTab, setHodHomeTab] = useState<'PENDING_APPROVAL' | 'ALL_REQUESTS'>(
    'PENDING_APPROVAL'
  );
  const [searchQuery, setSearchQuery] = useState('');

  // TG / Student sections
  const [tgSection, setTgSection] = useState<TgSection>('PENDING');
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
  const [pushRegistered, setPushRegistered] = useState(false);
  const [pushStatusMessage, setPushStatusMessage] = useState<string | null>(null);
  const [pushActivatedSuccess, setPushActivatedSuccess] = useState(false);
  const [justCompletedProfile, setJustCompletedProfile] = useState(false);
  const [foregroundToasts, setForegroundToasts] = useState<ForegroundToastItem[]>([]);
  const [highlightedRequestId, setHighlightedRequestId] = useState<string | null>(null);
  const [alertSnapshot, setAlertSnapshot] = useState<PendingRequestAlertSnapshot>(() =>
    pendingRequestAlertService.getSnapshot()
  );
  const knownRequestStatusesRef = useRef<Map<string, string>>(new Map());
  const sessionActivatedAtRef = useRef<number>(Date.now());
  const pendingDeepLinkRef = useRef<string | null>(
    typeof window !== 'undefined' &&
      window.location.search &&
      !window.location.search.includes('resetPassword') &&
      !window.location.search.includes('recoveryVerify') &&
      !window.location.search.includes('passwordRecoveryVerify') &&
      !window.location.search.includes('hodEmailVerify') &&
      isValidSafeInternalPath(window.location.pathname + window.location.search)
      ? window.location.pathname + window.location.search
      : null
  );

  // HOD Email Change verification route (?hodEmailVerify=1&token=...&uid=...&newEmail=...)
  const [pendingHodEmailVerify, setPendingHodEmailVerify] = useState<{
    url: string;
    newEmail: string;
    uid: string;
  } | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get('hodEmailVerify') === '1' || params.get('newEmail')) {
      return {
        url: window.location.href,
        newEmail: (params.get('newEmail') || '').trim().toLowerCase(),
        uid: (params.get('uid') || '').trim(),
      };
    }
    return null;
  });

  const [isHodProfileModalOpen, setIsHodProfileModalOpen] = useState(
    Boolean(pendingHodEmailVerify)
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
  const reconcileInFlightRef = useRef<boolean>(false);

  // Strip one-time verification query params from the address bar once captured in memory
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if ((pendingRecoveryVerify || pendingPasswordRecovery || pendingHodEmailVerify) && window.location.search) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, [pendingRecoveryVerify, pendingPasswordRecovery, pendingHodEmailVerify]);

  // ── Continuous Backend Server IST Synchronization (zero 1s App re-renders) ──
  useEffect(() => {
    const refreshServerNow = () => {
      setServerNowMs(getEstimatedServerNow());
    };

    const unsubClockSync = subscribeServerClockSync(refreshServerNow);
    let lastResyncAttemptMs = Date.now();
    void syncServerTimeOffset(true);
    refreshServerNow();

    const triggerResync = () => {
      expiryBackoffRef.current.clear();
      const now = Date.now();
      if (hasSyncedServerClock() && !isServerClockStale(120_000) && now - lastResyncAttemptMs < 120_000) {
        return;
      }
      if (!hasSyncedServerClock() && now - lastResyncAttemptMs < 15_000) {
        return;
      }
      lastResyncAttemptMs = now;
      void syncServerTimeOffset(true);
    };

    const handleVisibility = () => {
      const visible = document.visibilityState === 'visible';
      setIsTabVisible(visible);
      pendingRequestAlertService.handleVisibilityChange(visible);
      if (visible) {
        refreshServerNow();
        triggerResync();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', triggerResync);
      window.addEventListener('online', triggerResync);
    }

    let lastWallTickMs = Date.now();
    const wallJumpCheckTimer = setInterval(() => {
      const wallNow = Date.now();
      const wallJump = Math.abs(wallNow - lastWallTickMs);
      lastWallTickMs = wallNow;
      if (wallJump > 15_000) {
        lastResyncAttemptMs = wallNow;
        void syncServerTimeOffset(true);
      }
    }, 10_000);

    const periodicResyncTimer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        lastResyncAttemptMs = Date.now();
        void syncServerTimeOffset(true);
      }
    }, 300_000);

    return () => {
      unsubClockSync();
      clearInterval(wallJumpCheckTimer);
      clearInterval(periodicResyncTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', triggerResync);
        window.removeEventListener('online', triggerResync);
      }
    };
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

  useEffect(() => {
    return subscribeResourceExhausted(setResourceExhaustedBanner);
  }, []);

  useEffect(() => {
    if (!resourceExhaustedBanner || !authReady || !currentUser || !isTabVisible) {
      return;
    }
    const PROBE_INTERVAL_MS = 10 * 60 * 1000;
    const timerId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      void getDoc(doc(db, 'users', currentUser.uid))
        .then(() => {
          clearResourceExhausted();
          setListenerEpoch((prev) => prev + 1);
        })
        .catch(() => {
          // Quota still exhausted or offline; keep current UI state until next 10-minute probe
        });
    }, PROBE_INTERVAL_MS);

    return () => {
      window.clearInterval(timerId);
    };
  }, [resourceExhaustedBanner, authReady, currentUser?.uid, isTabVisible]);

  const refreshHodSummary = useCallback((targets?: HodRefreshTarget[]): Promise<void> => {
    const requested: HodRefreshTarget[] =
      targets === undefined ? ['batches', 'tgs', 'counts', 'staleHods'] : targets;
    if (requested.length === 0) {
      return Promise.resolve();
    }
    if (isResourceExhaustedActive()) {
      setActionError(
        'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
      );
      return Promise.resolve();
    }

    requested.forEach((t) => hodRefreshPendingTargetsRef.current.add(t));

    return new Promise<void>((resolve) => {
      hodRefreshResolversRef.current.push(resolve);
      if (hodRefreshDebounceTimerRef.current !== null) {
        clearTimeout(hodRefreshDebounceTimerRef.current);
      }

      hodRefreshDebounceTimerRef.current = setTimeout(() => {
        hodRefreshDebounceTimerRef.current = null;
        const pendingTargets = new Set(hodRefreshPendingTargetsRef.current);
        hodRefreshPendingTargetsRef.current.clear();
        const resolvers = hodRefreshResolversRef.current.splice(0);

        const flush = async () => {
          if (isResourceExhaustedActive() || pendingTargets.size === 0) {
            return;
          }
          try {
            const [fetchedBatches, fetchedTgs, counts, staleHods] = await Promise.all([
              pendingTargets.has('batches')
                ? batchService.fetchBatches(true)
                : Promise.resolve(null),
              pendingTargets.has('tgs')
                ? authService.fetchTGDirectory(true)
                : Promise.resolve(null),
              pendingTargets.has('counts')
                ? authService.fetchHodDashboardCounts(true)
                : Promise.resolve(null),
              pendingTargets.has('staleHods')
                ? authService.fetchStaleHodUsers(true)
                : Promise.resolve(null),
            ]);
            if (fetchedBatches !== null) setBatches(fetchedBatches);
            if (fetchedTgs !== null) setTgs(fetchedTgs);
            if (counts !== null) setHodCounts(counts);
            if (staleHods !== null) setStaleHodUsers(staleHods);
          } catch (err: unknown) {
            setActionError(formatUserErrorMessage(err, 'Unable to load dashboard summary.'));
          }
        };

        void flush().finally(() => {
          resolvers.forEach((r) => r());
        });
      }, 1500);
    });
  }, []);

  useEffect(() => {
    return () => {
      if (hodRefreshDebounceTimerRef.current !== null) {
        clearTimeout(hodRefreshDebounceTimerRef.current);
        hodRefreshDebounceTimerRef.current = null;
      }
      const resolvers = hodRefreshResolversRef.current.splice(0);
      resolvers.forEach((r) => r());
    };
  }, []);

  useEffect(() => {
    return listenerManager.subscribeAggregateSyncMeta(setSyncMeta);
  }, []);

  useEffect(() => {
    const unsubTabSync = crossTabSyncService.subscribe((msg) => {
      if (msg.type === 'SESSION_LOGOUT') {
        pendingRequestAlertService.cleanup();
        listenerManager.unsubscribeAll();
        setPushRegistered(false);
        setCurrentUser(null);
      }
    });
    const unsubInvalidation = cacheInvalidationService.subscribe((event) => {
      if (!event.fromSiblingTab || !currentUser || currentUser.role !== 'HOD') return;
      if (isResourceExhaustedActive()) return;

      const targets = new Set<HodRefreshTarget>();
      for (const d of event.domains) {
        if (d === 'all') {
          targets.add('batches');
          targets.add('tgs');
          targets.add('counts');
          targets.add('staleHods');
        } else if (d === 'batches') {
          targets.add('batches');
          targets.add('counts');
        } else if (d === 'tgs' || d === 'tgDirectory' || d === 'tgProfiles') {
          targets.add('tgs');
          targets.add('counts');
        } else if (d === 'students' || d === 'studentProfiles' || d === 'hodCounts') {
          targets.add('counts');
        }
      }
      if (targets.size > 0) {
        void refreshHodSummary(Array.from(targets));
      }
    });
    return () => {
      unsubTabSync();
      unsubInvalidation();
    };
  }, [currentUser, refreshHodSummary]);

  // Restore non-sensitive UI tab preferences and cached paginated history per authenticated UID
  useEffect(() => {
    if (!authReady || !currentUser || currentUser.role === 'GUARD') return;
    let cancelled = false;
    const uid = currentUser.uid;
    const role = currentUser.role;

    void (async () => {
      if (!pendingDeepLinkRef.current) {
        if (role === 'HOD') {
          const [savedSec, savedHomeTab] = await Promise.all([
            firestoreCacheService.getUiPref<HodSection>(uid, 'hodSection', 'HOME'),
            firestoreCacheService.getUiPref<'PENDING_APPROVAL' | 'ALL_REQUESTS'>(
              uid,
              'hodHomeTab',
              'PENDING_APPROVAL'
            ),
          ]);
          if (!cancelled) {
            setHodSection(savedSec);
            setHodHomeTab(savedHomeTab);
          }
        } else if (role === 'TG') {
          const savedTgSec = await firestoreCacheService.getUiPref<TgSection>(
            uid,
            'tgSection',
            'PENDING'
          );
          if (!cancelled) {
            setTgSection(savedTgSec);
          }
        } else if (role === 'STUDENT') {
          const savedStuTab = await firestoreCacheService.getUiPref<StudentTab>(
            uid,
            'studentTab',
            'ACTIVE_PASS'
          );
          if (!cancelled) {
            setStudentTab(savedStuTab);
          }
        }
      }

      const cachedHistoryState = await passService.getCachedHistoryState(role, uid);
      if (!cancelled && cachedHistoryState && cachedHistoryState.requests.length > 0) {
        setExtraHistoryRequests((prev) =>
          prev.length > 0 ? prev : cachedHistoryState.requests
        );
        if (!historyCursorRef.current && cachedHistoryState.serializedCursor) {
          historyCursorRef.current = cachedHistoryState.serializedCursor;
        }
        setHasMoreHistory(cachedHistoryState.hasMore);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authReady, currentUser?.uid, currentUser?.role]);

  useEffect(() => {
    if (!currentUser || currentUser.role !== 'HOD') return;
    void firestoreCacheService.setUiPref(currentUser.uid, 'hodSection', hodSection);
    void firestoreCacheService.setUiPref(currentUser.uid, 'hodHomeTab', hodHomeTab);
  }, [currentUser?.uid, currentUser?.role, hodSection, hodHomeTab]);

  useEffect(() => {
    if (!currentUser || currentUser.role !== 'TG') return;
    void firestoreCacheService.setUiPref(currentUser.uid, 'tgSection', tgSection);
  }, [currentUser?.uid, currentUser?.role, tgSection]);

  useEffect(() => {
    if (!currentUser || currentUser.role !== 'STUDENT') return;
    void firestoreCacheService.setUiPref(currentUser.uid, 'studentTab', studentTab);
  }, [currentUser?.uid, currentUser?.role, studentTab]);

  // ── Realtime Firestore listeners (attached ONLY when authenticated) ───────
  useEffect(() => {
    setExtraHistoryRequests([]);
    historyCursorRef.current = null;
    setHasMoreHistory(true);
    expiringIdsRef.current.clear();
    expiryBackoffRef.current.clear();

    if (!authReady || !currentUser) {
      hodStaleSweepDoneUidRef.current = null;
      storagePersistRequestedUidRef.current = null;
      listenerManager.unsubscribeByPrefix('tgStudents:');
      setRequests([]);
      setBatches([]);
      setTgs([]);
      setHodCounts({ totalStudents: 0, totalTGs: 0 });
      setStaleHodUsers([]);
      setTgStudents([]);
      setTgStudentCount(0);
      setStudentProfile(null);
      setTgProfile(null);
      setNotifications([]);
      setInspectPassTarget(null);
      setHighlightedRequestId(null);
      setHodSection('HOME');
      setTgSection('PENDING');
      setStudentTab('ACTIVE_PASS');
      return;
    }

    if (storagePersistRequestedUidRef.current !== currentUser.uid) {
      storagePersistRequestedUidRef.current = currentUser.uid;
      if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
        void navigator.storage.persist().catch(() => {});
      }
    }

    if (currentUser.role === 'GUARD') {
      listenerManager.unsubscribeByPrefix('tgStudents:');
      setRequests([]);
      setBatches([]);
      setTgs([]);
      setHodCounts({ totalStudents: 0, totalTGs: 0 });
      setStaleHodUsers([]);
      setTgStudentCount(0);
      setNotifications([]);
      return;
    }

    let cancelled = false;
    const unsubs: Array<() => void> = [];
    const PENDING_CAP_WARNING = 'Showing the 200 oldest pending requests';

    // Only attach operational gate-pass listeners once password change & onboarding complete (HOD is pre-completed)
    const isOperational =
      currentUser.role === 'HOD' ||
      (!currentUser.mustChangePassword && currentUser.profileCompleted);

    if (isOperational) {
      unsubs.push(
        passService.subscribeRequests(
          currentUser.uid,
          currentUser.role,
          setRequests,
          undefined,
          currentUser.role === 'HOD'
            ? {
                onPendingCapWarning: (warning) => {
                  if (cancelled) return;
                  if (warning) {
                    setActionError(warning);
                  } else {
                    setActionError((prev) =>
                      prev === PENDING_CAP_WARNING ? null : prev
                    );
                  }
                },
              }
            : undefined
        )
      );
      unsubs.push(notificationService.subscribeMyNotifications(currentUser.uid, setNotifications));
    } else {
      setNotifications([]);
    }

    if (currentUser.role === 'STUDENT') {
      unsubs.push(authService.subscribeStudentProfile(currentUser.uid, setStudentProfile));
      if (!currentUser.profileCompleted) {
        void Promise.all([
          batchService.fetchBatches(),
          authService.fetchTGDirectory(),
        ])
          .then(([fetchedBatches, fetchedTgs]) => {
            if (cancelled) return;
            setBatches(fetchedBatches);
            setTgs(fetchedTgs);
          })
          .catch((err: unknown) => {
            if (!cancelled) {
              setActionError(
                formatUserErrorMessage(err, 'Unable to load batches and TG directory right now.')
              );
            }
          });
      }
    }

    if (currentUser.role === 'TG') {
      unsubs.push(authService.subscribeTGProfile(currentUser.uid, setTgProfile));
      if (isOperational) {
        const tgUid = currentUser.uid;
        // Hydrate cached assigned students immediately (0 reads) for sidebar counts & branch filters;
        // if warm cache is empty, fetch only the cached aggregate count (1 read) without attaching the list stream.
        void authService
          .getWarmStudentsForTG(tgUid)
          .then((warmStudents) => {
            if (cancelled) return;
            if (warmStudents.length > 0) {
              setTgStudents((prev) => (prev.length > 0 ? prev : warmStudents));
              setTgStudentCount(warmStudents.length);
            } else {
              void authService
                .fetchTgAssignedStudentCount(tgUid)
                .then((count) => {
                  if (!cancelled) {
                    setTgStudentCount(count);
                  }
                })
                .catch(() => {});
            }
          })
          .catch(() => {});
      }
    }

    if (currentUser.role === 'HOD') {
      void Promise.all([
        batchService.fetchBatches(),
        authService.fetchTGDirectory(),
        authService.fetchHodDashboardCounts(),
        authService.fetchStaleHodUsers(),
      ])
        .then(([fetchedBatches, fetchedTgs, counts, staleHods]) => {
          if (cancelled) return;
          setBatches(fetchedBatches);
          setTgs(fetchedTgs);
          setHodCounts(counts);
          setStaleHodUsers(staleHods);
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setActionError(formatUserErrorMessage(err, 'Unable to load dashboard summary.'));
          }
        });

      if (hodStaleSweepDoneUidRef.current !== currentUser.uid && !isResourceExhaustedActive()) {
        hodStaleSweepDoneUidRef.current = currentUser.uid;
        void passService.reconcileStaleHodActivePasses({
          hodUid: currentUser.uid,
          hodName: currentUser.displayName,
        });
      }
    }

    return () => {
      cancelled = true;
      unsubs.forEach((u) => u());
    };
  }, [
    authReady,
    currentUser?.uid,
    currentUser?.role,
    currentUser?.mustChangePassword,
    currentUser?.profileCompleted,
    listenerEpoch,
  ]);

  // Lazy TG Assigned Students listener: only attached when TG views 'STUDENTS' tab, with 2m grace period
  useEffect(() => {
    if (
      !authReady ||
      !currentUser ||
      currentUser.role !== 'TG' ||
      currentUser.mustChangePassword ||
      !currentUser.profileCompleted ||
      tgSection !== 'STUDENTS'
    ) {
      return;
    }

    return authService.subscribeStudentsForTG(
      currentUser.uid,
      (students) => {
        setTgStudents(students);
        setTgStudentCount(students.length);
      },
      undefined,
      { gracePeriodMs: 120_000 }
    );
  }, [
    authReady,
    currentUser?.uid,
    currentUser?.role,
    currentUser?.mustChangePassword,
    currentUser?.profileCompleted,
    tgSection,
    listenerEpoch,
  ]);

  // Students read ONLY their own batch document and their own assigned TG directory entry
  useEffect(() => {
    if (
      !authReady ||
      !currentUser ||
      currentUser.role !== 'STUDENT' ||
      !currentUser.profileCompleted ||
      !studentProfile
    ) {
      return;
    }

    let cancelled = false;
    void Promise.all([
      studentProfile.batchId
        ? batchService.getBatchById(studentProfile.batchId)
        : Promise.resolve(null),
      studentProfile.assignedTgUid
        ? authService.getTGDirectoryEntry(studentProfile.assignedTgUid)
        : Promise.resolve(null),
    ])
      .then(([ownBatch, ownTg]) => {
        if (cancelled) return;
        setBatches(ownBatch ? [ownBatch] : []);
        setTgs(ownTg ? [ownTg] : []);
      })
      .catch(() => {
        // Non-blocking fallback uses studentProfile fields
      });

    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    currentUser?.uid,
    currentUser?.role,
    currentUser?.profileCompleted,
    studentProfile?.batchId,
    studentProfile?.assignedTgUid,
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
        if (section === 'HISTORY') setHodSection('HISTORY');
        else setHodSection('HOME');
        if (tab === 'ALL_REQUESTS') setHodHomeTab('ALL_REQUESTS');
        else setHodHomeTab('PENDING_APPROVAL');
        if (reqId) {
          const match = requests.find((r) => r.id === reqId);
          if (match) setInspectPassTarget(match);
        }
      } else if (currentUser.role === 'TG') {
        if (section === 'HISTORY') setTgSection('HISTORY');
        else if (section === 'STUDENTS') setTgSection('STUDENTS');
        else setTgSection('PENDING');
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
    if (!authReady || !currentUser || currentUser.role === 'GUARD') {
      setForegroundToasts([]);
      setPushRegistered(false);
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
          setPushRegistered(res.ok);
          if (!res.ok && res.message) {
            setPushStatusMessage(res.message);
          } else if (res.ok) {
            setPushStatusMessage(null);
          }
        }
      } else {
        setPushRegistered(false);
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
    // Synchronously unlock Web Audio inside the same user gesture for TG & HOD authorities
    if (currentUser.role === 'TG' || currentUser.role === 'HOD') {
      void pendingRequestAlertService.enableSound();
    }
    setPushBusy(true);
    setPushStatusMessage(null);
    setPushActivatedSuccess(false);
    try {
      const res = await pushService.syncDevicePushToken({ requestPermission: true });
      setPushPermission(getBrowserPermissionState());
      setPushRegistered(res.ok);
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

  const mergedRequests = useMemo(() => {
    if (extraHistoryRequests.length === 0) return requests;
    const liveIds = new Set(requests.map((r) => r.id));
    const liveCap =
      currentUser?.role === 'STUDENT' ? 10 : currentUser?.role === 'TG' ? 30 : 25;
    const isLiveServerSnapshot =
      syncMeta?.lastSyncedAt !== null && !syncMeta?.fromCache && !syncMeta?.isOffline;
    const minLiveCreatedAt =
      requests.length > 0 ? requests[requests.length - 1].createdAt : 0;

    const map = new Map<string, GatePassRequest>();
    for (const r of extraHistoryRequests) {
      const coveredByLiveWindow =
        isLiveServerSnapshot &&
        (currentUser?.role === 'STUDENT' || currentUser?.role === 'TG') &&
        (requests.length < liveCap || r.createdAt >= minLiveCreatedAt);
      if (coveredByLiveWindow && !liveIds.has(r.id)) {
        continue;
      }
      map.set(r.id, r);
    }
    for (const r of requests) map.set(r.id, r);
    return Array.from(map.values()).sort((a, b) => b.createdAt - a.createdAt);
  }, [
    requests,
    extraHistoryRequests,
    currentUser?.role,
    syncMeta?.lastSyncedAt,
    syncMeta?.fromCache,
    syncMeta?.isOffline,
  ]);

  // ── Continuous Audible Pending Alert Engine (Reuses existing Firestore snapshots) ──
  useEffect(() => {
    const unsub = pendingRequestAlertService.subscribe(setAlertSnapshot);
    return () => {
      unsub();
      pendingRequestAlertService.cleanup();
    };
  }, []);

  useEffect(() => {
    if (!authReady || !currentUser) {
      pendingRequestAlertService.cleanup();
      return;
    }
    const isOperational =
      currentUser.role === 'HOD' ||
      (!currentUser.mustChangePassword && currentUser.profileCompleted);
    if (!isOperational || (currentUser.role !== 'TG' && currentUser.role !== 'HOD')) {
      pendingRequestAlertService.cleanup();
      return;
    }
    pendingRequestAlertService.syncRequests(mergedRequests, currentUser.role, currentUser.uid);
  }, [
    authReady,
    currentUser?.uid,
    currentUser?.role,
    currentUser?.mustChangePassword,
    currentUser?.profileCompleted,
    mergedRequests,
  ]);

  // Unlock suspended AudioContext automatically on the first user tap/key after reload if previously enabled
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!currentUser || (currentUser.role !== 'TG' && currentUser.role !== 'HOD')) return;
    if (!alertSnapshot.soundEnabled || alertSnapshot.audioUnlocked) return;

    const handleGesture = () => {
      void pendingRequestAlertService.tryAutoUnlockFromGesture();
    };
    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', handleGesture);
      window.removeEventListener('keydown', handleGesture);
    };
  }, [currentUser?.role, alertSnapshot.soundEnabled, alertSnapshot.audioUnlocked]);

  // Reset live transition baseline when authenticated session changes
  useEffect(() => {
    knownRequestStatusesRef.current.clear();
    sessionActivatedAtRef.current = Date.now();
  }, [currentUser?.uid, currentUser?.role, currentUser?.profileCompleted, currentUser?.mustChangePassword]);

  // Fallback live foreground & browser notifications from Firestore snapshot transitions when FCM push is offline/unconfigured
  useEffect(() => {
    if (!authReady || !currentUser) return;
    const isOperational =
      currentUser.role === 'HOD' ||
      (!currentUser.mustChangePassword && currentUser.profileCompleted);
    if (!isOperational) return;

    const known = knownRequestStatusesRef.current;
    const liveCutoffMs = sessionActivatedAtRef.current - 5000;

    for (const req of mergedRequests) {
      const prevStatus = known.get(req.id);
      known.set(req.id, req.status);
      if (prevStatus === req.status) continue;

      const latestActivityMs = Math.max(req.updatedAt || 0, req.createdAt || 0);
      if (latestActivityMs < liveCutoffMs) continue;

      let toastItem: ForegroundToastItem | null = null;
      if (currentUser.role === 'TG' && req.tgUid === currentUser.uid && req.status === 'PENDING_TG') {
        toastItem = {
          id: `GATE_PASS_CREATED_${req.id}`,
          title: `New Gate Pass Request (${req.gatePassNo})`,
          body: `${req.studentName} (${req.branch}) requested a gate pass: "${req.reason}"`,
          safeInternalUrl: `/?section=PENDING&requestId=${encodeURIComponent(req.id)}`,
          eventType: 'GATE_PASS_CREATED',
          requestId: req.id,
          receivedAt: Date.now(),
        };
      } else if (currentUser.role === 'HOD' && req.status === 'PENDING_HOD') {
        toastItem = {
          id: `TG_APPROVED_${req.id}`,
          title: `Gate Pass Pending HOD Approval (${req.gatePassNo})`,
          body: `TG ${req.tgName || 'Teacher Guardian'} approved ${req.studentName}'s gate pass request.`,
          safeInternalUrl: `/?section=HOME&tab=PENDING_APPROVAL&requestId=${encodeURIComponent(req.id)}`,
          eventType: 'TG_APPROVED',
          requestId: req.id,
          receivedAt: Date.now(),
        };
      } else if (
        currentUser.role === 'STUDENT' &&
        req.studentUid === currentUser.uid &&
        req.status === 'APPROVED_ACTIVE' &&
        !isPassLogicallyExpired(req, getEstimatedServerNow())
      ) {
        toastItem = {
          id: `HOD_APPROVED_${req.id}`,
          title: `Gate Pass Approved & Active (${req.gatePassNo})`,
          body: 'Approved by HOD. Your digital gate pass is active for 30 minutes.',
          safeInternalUrl: `/?tab=ACTIVE_PASS&requestId=${encodeURIComponent(req.id)}`,
          eventType: 'HOD_APPROVED',
          requestId: req.id,
          receivedAt: Date.now(),
        };
      }

      if (!toastItem) continue;

      // Only emit fallback toast/browser notification when FCM did not already register/deliver
      if (!pushRegistered) {
        const currentToast = toastItem;
        setForegroundToasts((prev) => {
          if (prev.some((t) => t.id === currentToast.id)) return prev;
          return [currentToast, ...prev].slice(0, 3);
        });
        setTimeout(() => {
          setForegroundToasts((prev) => prev.filter((t) => t.id !== currentToast.id));
        }, 8000);

        if (
          typeof window !== 'undefined' &&
          'Notification' in window &&
          Notification.permission === 'granted'
        ) {
          const showFallbackBrowserNotification = async () => {
            try {
              if ('serviceWorker' in navigator) {
                const reg = await navigator.serviceWorker.getRegistration('/');
                if (reg && typeof reg.showNotification === 'function') {
                  await reg.showNotification(currentToast.title, {
                    body: currentToast.body,
                    icon: '/assets/sistec-logo.png',
                    badge: '/assets/sistec-logo.png',
                    tag: currentToast.id,
                    data: { safeInternalUrl: currentToast.safeInternalUrl },
                  });
                  return;
                }
              }
            } catch {
              // Fallback to standard Notification constructor below
            }
            try {
              new Notification(currentToast.title, {
                body: currentToast.body,
                icon: '/assets/sistec-logo.png',
                tag: currentToast.id,
              });
            } catch {
              // Ignore browsers disallowing window.Notification constructor
            }
          };
          void showFallbackBrowserNotification();
        }
      }
    }
  }, [
    authReady,
    currentUser?.uid,
    currentUser?.role,
    currentUser?.mustChangePassword,
    currentUser?.profileCompleted,
    mergedRequests,
    pushRegistered,
  ]);

  const handleLoadMoreHistory = useCallback(async () => {
    if (!currentUser || loadingMoreHistory || !hasMoreHistory) return;
    setLoadingMoreHistory(true);
    try {
      let cursor = historyCursorRef.current;
      const liveCap = currentUser.role === 'HOD' ? 25 : currentUser.role === 'TG' ? 30 : 10;
      let page = await passService.fetchHistoryPage({
        role: currentUser.role,
        uid: currentUser.uid,
        pageSize: cursor ? 50 : liveCap,
        cursor,
      });
      if (!cursor && page.hasMore && (page.nextCursor || page.serializedCursor)) {
        cursor = page.nextCursor ?? page.serializedCursor;
        page = await passService.fetchHistoryPage({
          role: currentUser.role,
          uid: currentUser.uid,
          pageSize: 50,
          cursor,
        });
      }
      const nextPersistableCursor = page.serializedCursor ?? null;
      historyCursorRef.current = page.nextCursor ?? nextPersistableCursor;
      setHasMoreHistory(page.hasMore);
      setExtraHistoryRequests((prev) => {
        const map = new Map<string, GatePassRequest>();
        for (const r of prev) map.set(r.id, r);
        for (const r of page.requests) map.set(r.id, r);
        const merged = Array.from(map.values()).sort((a, b) => b.createdAt - a.createdAt);
        void passService.persistHistoryState(currentUser.role, currentUser.uid, {
          requests: merged,
          serializedCursor: nextPersistableCursor,
          hasMore: page.hasMore,
        });
        return merged;
      });
    } catch (err) {
      setActionError(formatUserErrorMessage(err, 'Unable to load older gate pass history.'));
    } finally {
      setLoadingMoreHistory(false);
    }
  }, [currentUser, loadingMoreHistory, hasMoreHistory]);

  // Wake serverNowMs ONLY at the exact next APPROVED_ACTIVE expiry boundary (instead of every second)
  useEffect(() => {
    let nextBoundaryAt: number | null = null;
    for (const r of mergedRequests) {
      if (r.status !== 'APPROVED_ACTIVE') continue;
      const exp =
        typeof r.expiresAt === 'number' && r.expiresAt > 0
          ? r.expiresAt
          : typeof r.passActivatedAt === 'number' && r.passActivatedAt > 0
          ? r.passActivatedAt + PASS_VALIDITY_MS
          : 0;
      if (exp > serverNowMs && (nextBoundaryAt === null || exp < nextBoundaryAt)) {
        nextBoundaryAt = exp;
      }
    }
    if (nextBoundaryAt === null) return;
    const delayMs = Math.min(Math.max(nextBoundaryAt - serverNowMs + 50, 50), 3_600_000);
    const timer = setTimeout(() => {
      setServerNowMs(getEstimatedServerNow());
    }, delayMs);
    return () => clearTimeout(timer);
  }, [mergedRequests, serverNowMs]);

  // ── Event-driven auto-expiration (server-time synced, role-staggered, visibility-aware) ──
  useEffect(() => {
    if (
      !currentUser ||
      currentUser.role === 'GUARD' ||
      !isTabVisible ||
      resourceExhaustedBanner ||
      mergedRequests.length === 0
    ) {
      return;
    }

    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const jitterBytes = new Uint16Array(1);
    crypto.getRandomValues(jitterBytes);
    const jitterMs = jitterBytes[0] % 2500;
    const roleStaggerMs = getRoleExpiryStaggerMs(currentUser.role);
    const effectiveBufferMs = roleStaggerMs + jitterMs;

    const scheduleOrReconcile = async () => {
      if (cancelled || !isTabVisible) return;
      if (!hasSyncedServerClock() || isServerClockStale(60_000)) {
        await syncServerTimeOffset(isServerClockStale(60_000));
        if (cancelled || !isTabVisible) return;
      }

      const activeIds = new Set(
        mergedRequests.filter((r) => r.status === 'APPROVED_ACTIVE').map((r) => r.id)
      );
      for (const id of expiryBackoffRef.current.keys()) {
        if (!activeIds.has(id)) {
          expiryBackoffRef.current.delete(id);
        }
      }

      const now = getEstimatedServerNow();
      const eligibleNow: GatePassRequest[] = [];
      const futureCandidates: GatePassRequest[] = [];
      let earliestBackoffDelayMs: number | null = null;

      for (const req of mergedRequests) {
        if (req.status !== 'APPROVED_ACTIVE' || expiringIdsRef.current.has(req.id)) {
          continue;
        }
        const backoff = expiryBackoffRef.current.get(req.id);
        if (backoff && now < backoff.nextRetryAt) {
          const waitMs = backoff.nextRetryAt - now;
          if (earliestBackoffDelayMs === null || waitMs < earliestBackoffDelayMs) {
            earliestBackoffDelayMs = waitMs;
          }
          continue;
        }
        if (isPassLogicallyExpired(req, now, effectiveBufferMs)) {
          eligibleNow.push(req);
        } else {
          futureCandidates.push(req);
        }
      }

      if (eligibleNow.length > 0 && !reconcileInFlightRef.current) {
        reconcileInFlightRef.current = true;
        for (const r of eligibleNow) expiringIdsRef.current.add(r.id);
        try {
          const result = await passService.reconcileExpiredPasses({
            requests: eligibleNow,
            actorUid: currentUser.uid,
            actorRole: currentUser.role,
            actorName: currentUser.displayName,
            staggerMs: effectiveBufferMs,
            maxBatch: 15,
          });
          const postSyncNow = getEstimatedServerNow();
          for (const id of result.expiredIds) {
            expiryBackoffRef.current.delete(id);
          }
          for (const id of result.failedIds) {
            const prev = expiryBackoffRef.current.get(id)?.attempts ?? 0;
            const retryDelayMs = 30_000 * Math.pow(2, Math.min(prev, 3));
            const nextRetryAt = postSyncNow + retryDelayMs;
            expiryBackoffRef.current.set(id, {
              attempts: prev + 1,
              nextRetryAt,
            });
            if (earliestBackoffDelayMs === null || retryDelayMs < earliestBackoffDelayMs) {
              earliestBackoffDelayMs = retryDelayMs;
            }
          }
        } finally {
          for (const r of eligibleNow) expiringIdsRef.current.delete(r.id);
          reconcileInFlightRef.current = false;
        }
      }

      if (cancelled) return;

      const nextExpiryDelay = getNextExpiryTriggerDelayMs(
        futureCandidates,
        currentUser.role,
        getEstimatedServerNow(),
        jitterMs
      );

      let nextWakeMs: number | null = nextExpiryDelay;
      if (earliestBackoffDelayMs !== null) {
        nextWakeMs =
          nextWakeMs === null ? earliestBackoffDelayMs : Math.min(nextWakeMs, earliestBackoffDelayMs);
      }

      if (nextWakeMs !== null) {
        timerId = setTimeout(() => {
          void scheduleOrReconcile();
        }, Math.min(Math.max(nextWakeMs, 250), 3_600_000));
      }
    };

    void scheduleOrReconcile();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };
  }, [mergedRequests, currentUser, isTabVisible, resourceExhaustedBanner]);

  // ── Auth handlers ────────────────────────────────────────────────────────
  const handleLoginSuccess = (user: UserAccount) => {
    setCurrentUser(user);
    setAuthError(null);
    if (user.role === 'STUDENT' && !user.mustChangePassword && !user.profileCompleted) {
      setIsProfileModalOpen(true);
    }
  };

  const handleLogout = async () => {
    pendingRequestAlertService.cleanup();
    setPushRegistered(false);
    try {
      await authService.logout();
    } finally {
      setCurrentUser(null);
      setPushActivatedSuccess(false);
      setJustCompletedProfile(false);
      setPushBannerDismissed(false);
    }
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
      setActionError(formatUserErrorMessage(err, 'Failed to approve request.'));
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
      setActionError(formatUserErrorMessage(err, 'Failed to finalize gate pass approval.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleHodOverrideActivate = async (req: GatePassRequest) => {
    if (!currentUser) return;
    setActionError(null);
    setBusyId(req.id);
    try {
      await passService.hodOverrideActivate(
        req.id,
        req.studentUid,
        currentUser.uid,
        currentUser.displayName
      );
    } catch (err: unknown) {
      setActionError(formatUserErrorMessage(err, 'Failed to activate gate pass via override.'));
    } finally {
      setBusyId(null);
    }
  };

  const handleTgReject = async (req: GatePassRequest) => {
    if (!currentUser) return;
    setActionError(null);
    setBusyId(req.id);
    try {
      await passService.tgReject(req.id, req.studentUid);
      setExtraHistoryRequests((prev) =>
        prev.some((item) => item.id === req.id)
          ? prev.filter((item) => item.id !== req.id)
          : prev
      );
    } catch (err: unknown) {
      setActionError(formatUserErrorMessage(err, 'Failed to reject gate pass request.'));
    } finally {
      setBusyId(null);
    }
  };

  // ── Derived Request Selectors (must run unconditionally before early returns) ──
  const currentUid = currentUser?.uid || '';
  const studentRequests = useMemo(
    () => (currentUid ? mergedRequests.filter((r) => r.studentUid === currentUid) : []),
    [mergedRequests, currentUid]
  );
  const activeStudentPass = useMemo(
    () =>
      studentRequests.find(
        (r) => r.status === 'APPROVED_ACTIVE' && !isPassLogicallyExpired(r, serverNowMs)
      ),
    [studentRequests, serverNowMs]
  );
  const latestStudentRequest = studentRequests[0];

  const tgAllRequests = useMemo(
    () => (currentUid ? mergedRequests.filter((r) => r.tgUid === currentUid) : []),
    [mergedRequests, currentUid]
  );
  const tgPendingRequests = useMemo(
    () => tgAllRequests.filter((r) => r.status === 'PENDING_TG'),
    [tgAllRequests]
  );

  // HOD KPIs (driven by getCountFromServer counts + live active/recent requests)
  const totalStudents = hodCounts.totalStudents;
  const totalTGs = hodCounts.totalTGs;
  const pendingTgRequests = useMemo(
    () => mergedRequests.filter((r) => r.status === 'PENDING_TG'),
    [mergedRequests]
  );
  const pendingHodRequests = useMemo(
    () => mergedRequests.filter((r) => r.status === 'PENDING_HOD'),
    [mergedRequests]
  );
  const pendingTgCount = pendingTgRequests.length;
  const pendingHodCount = pendingHodRequests.length;
  const approvedTodayCount = useMemo(
    () =>
      mergedRequests.filter(
        (r) => r.status === 'APPROVED_ACTIVE' || r.hodDecision === 'APPROVED'
      ).length,
    [mergedRequests]
  );
  const expiredOrPastCount = useMemo(
    () =>
      mergedRequests.filter(
        (r) => r.status === 'EXPIRED' || isPassLogicallyExpired(r, serverNowMs)
      ).length,
    [mergedRequests, serverNowMs]
  );

  const renderResourceExhaustedBanner = () =>
    resourceExhaustedBanner ? (
      <div
        role="alert"
        className="w-full bg-amber-50 border-b border-amber-200 px-4 py-2.5 text-xs text-amber-900 flex items-center justify-between gap-3 z-50"
      >
        <div className="flex items-center gap-2 font-semibold">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            Service is busy, try again later. Active gate passes and core approvals continue; admin screens resume automatically after the daily reset.
          </span>
        </div>
        <button
          type="button"
          onClick={() => clearResourceExhausted()}
          aria-label="Dismiss service busy notice"
          className="p-1 rounded-lg text-amber-700 hover:bg-amber-100"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    ) : null;

  // ── Loading & Auth Pipeline Gates (Non-Bypassable) ───────────────────────
  // Dedicated Password Reset Link Handler (prioritized before auth gate)
  if (resetOobCode) {
    return (
      <>
        {renderResourceExhaustedBanner()}
        <ResetPasswordScreen
          oobCode={resetOobCode}
          onBackToLogin={() => {
            setResetOobCode(null);
            if (typeof window !== 'undefined') {
              window.history.replaceState({}, '', window.location.pathname);
            }
          }}
        />
      </>
    );
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-900 text-white flex flex-col">
        {renderResourceExhaustedBanner()}
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="text-center space-y-3">
            <div className="w-10 h-10 border-4 border-yellow-400 border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-xs text-slate-300 font-semibold tracking-wide">
              Connecting to SISTec Digital Gate Pass…
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <>
        {renderResourceExhaustedBanner()}
        <LoginPage
          onLoginSuccess={handleLoginSuccess}
          initialError={authError}
          initialPasswordRecovery={pendingPasswordRecovery}
          onClearPasswordRecovery={() => setPendingPasswordRecovery(null)}
          onOpenResetOobCode={(code) => setResetOobCode(code)}
        />
      </>
    );
  }

  // Dedicated Guard Dashboard (skips Student/TG onboarding, password gate, and push banners)
  if (currentUser.role === 'GUARD') {
    return (
      <>
        {renderResourceExhaustedBanner()}
        <GuardDashboardShell user={currentUser} onLogout={handleLogout} />
      </>
    );
  }

  // Gate 1: Mandatory First-Login Password Change (applies to BOTH Students and TGs)
  if (currentUser.mustChangePassword && currentUser.role !== 'HOD') {
    return (
      <>
        {renderResourceExhaustedBanner()}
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
      </>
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
      <>
        {renderResourceExhaustedBanner()}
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
      </>
    );
  }

  // Gate 2B: Mandatory Student Profile & Live Photo Onboarding
  if (currentUser.role === 'STUDENT' && !currentUser.profileCompleted) {
    return (
      <>
        {renderResourceExhaustedBanner()}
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
      </>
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
    photoUrl: undefined,
    photoPath: '',
    recoveryEmail: currentUser.recoveryEmail || '',
    recoveryEmailVerified: Boolean(currentUser.recoveryEmailVerified),
    profileCompletedAt: currentUser.createdAt,
    createdAt: currentUser.createdAt,
  };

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

  const renderPendingAlertControl = (roleLabel: 'TG' | 'HOD') => (
    <PendingSoundAlertControl
      snapshot={alertSnapshot}
      roleLabel={roleLabel}
      showJumpToPending={
        roleLabel === 'TG'
          ? tgSection !== 'PENDING'
          : hodSection !== 'HOME' || hodHomeTab !== 'PENDING_APPROVAL'
      }
      onJumpToPending={() => {
        if (roleLabel === 'TG') {
          setTgSection('PENDING');
        } else {
          setHodSection('HOME');
          setHodHomeTab('PENDING_APPROVAL');
        }
      }}
      onEnableSound={() => pendingRequestAlertService.enableSound()}
      onToggleMute={() => pendingRequestAlertService.toggleMute()}
      onPlayTestBeep={() => pendingRequestAlertService.playTestBeep()}
      onVolumeChange={(v) => pendingRequestAlertService.setVolume(v)}
      onSilenceTemporarily={(ms) => pendingRequestAlertService.silenceTemporarily(ms)}
      onClearSilence={() => pendingRequestAlertService.clearSilence()}
    />
  );

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans selection:bg-blue-600 selection:text-white">
      {renderResourceExhaustedBanner()}
      {currentUser.role === 'HOD' ? (
        <HodDashboardShell
          currentUser={currentUser}
          syncMeta={syncMeta}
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
          allRequests={mergedRequests}
          busyId={busyId}
          onInspectPass={setInspectPassTarget}
          onHodOverrideActivate={handleHodOverrideActivate}
          batches={batches}
          tgs={tgs}
          hasMoreHistory={hasMoreHistory}
          loadingMoreHistory={loadingMoreHistory}
          onLoadMoreHistory={handleLoadMoreHistory}
          onRefreshHodData={(domains) => void refreshHodSummary(domains)}
          notificationBell={renderNotificationBell('light')}
          notificationBanner={renderNotificationBanner()}
          pendingAlertControl={renderPendingAlertControl('HOD')}
          onOpenEditProfile={() => setIsHodProfileModalOpen(true)}
        />
      ) : currentUser.role === 'STUDENT' ? (
        <StudentDashboardShell
          currentUser={currentUser}
          serverNowMs={serverNowMs}
          syncMeta={syncMeta}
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
          hasMoreHistory={hasMoreHistory}
          loadingMoreHistory={loadingMoreHistory}
          onLoadMoreHistory={handleLoadMoreHistory}
          notificationBell={renderNotificationBell('dark')}
          notificationBanner={renderNotificationBanner()}
        />
      ) : (
        <TgDashboardShell
          currentUser={currentUser}
          syncMeta={syncMeta}
          actionError={actionError}
          onDismissActionError={() => setActionError(null)}
          onLogout={handleLogout}
          tgSection={tgSection}
          onChangeTgSection={setTgSection}
          tgPendingRequests={tgPendingRequests}
          tgAllRequests={tgAllRequests}
          tgStudents={tgStudents}
          tgStudentCount={tgStudentCount}
          busyId={busyId}
          highlightedRequestId={highlightedRequestId}
          onTgApprove={handleTgApprove}
          onTgReject={handleTgReject}
          hasMoreHistory={hasMoreHistory}
          loadingMoreHistory={loadingMoreHistory}
          onLoadMoreHistory={handleLoadMoreHistory}
          notificationBell={renderNotificationBell('light')}
          notificationBanner={renderNotificationBanner()}
          pendingAlertControl={renderPendingAlertControl('TG')}
        />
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
        onBatchUpdated={() => void refreshHodSummary(['batches', 'tgs', 'counts'])}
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

      {currentUser.role === 'HOD' && (
        <HodProfileEditModal
          isOpen={isHodProfileModalOpen}
          onClose={() => {
            setIsHodProfileModalOpen(false);
            setPendingHodEmailVerify(null);
          }}
          currentUser={currentUser}
          initialVerificationUrl={pendingHodEmailVerify?.url || null}
          initialNewEmail={pendingHodEmailVerify?.newEmail || null}
          onNameUpdated={(newName) => {
            setCurrentUser((prev) => (prev ? { ...prev, displayName: newName } : prev));
          }}
          onEmailUpdated={(res) => {
            if (res.requiresRelogin) {
              setIsHodProfileModalOpen(false);
              setPendingHodEmailVerify(null);
              setCurrentUser(null);
            } else {
              setCurrentUser((prev) =>
                prev ? { ...prev, loginId: res.newEmail, recoveryEmail: res.newEmail } : prev
              );
              setIsHodProfileModalOpen(false);
              setPendingHodEmailVerify(null);
            }
          }}
        />
      )}

      {/* HOD Pass Inspection & Approval Modal (Approves PENDING_HOD, Read-Only for History) */}
      {inspectPassTarget && currentUser.role === 'HOD' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-200 my-6">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">Gate Pass Inspection</h3>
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
                  <StudentPhoto
                    photoVersionId={inspectPassTarget.photoVersionId}
                    legacyPhotoUrl={inspectPassTarget.photoUrl}
                    alt={inspectPassTarget.studentName}
                    imgClassName="w-full h-full object-cover"
                  />
                </div>
                <div className="space-y-1.5 flex-1">
                  <div className="text-base font-bold text-slate-900">
                    {inspectPassTarget.studentName}
                  </div>
                  <div className="text-slate-600 font-semibold">{inspectPassTarget.branch}</div>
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

              <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
                <div className="flex items-center justify-between gap-2 border-b border-slate-200 pb-2">
                  <span className="text-[11px] font-extrabold uppercase text-slate-400">
                    Current Status
                  </span>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <span className="font-extrabold text-[#0b235a]">
                      {getHodRequestDisplayStatus(inspectPassTarget, serverNowMs).label}
                    </span>
                    {inspectPassTarget.hodOverride === true && (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-amber-300 bg-amber-50 text-amber-900 text-[11px] font-extrabold">
                        HOD override (TG absent)
                      </span>
                    )}
                  </div>
                </div>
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
                    <span className="text-slate-400 block">Submitted (IST)</span>
                    <span className="font-mono">{formatIST(inspectPassTarget.createdAt)}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Assigned TG ({inspectPassTarget.tgName})</span>
                    {inspectPassTarget.tgDecidedAt ? (
                      <span className="font-mono text-emerald-700 font-semibold">
                        Approved • {formatIST(inspectPassTarget.tgDecidedAt)}
                      </span>
                    ) : inspectPassTarget.hodOverride === true ? (
                      <span className="text-amber-800 font-semibold">
                        TG Absent • Bypassed by HOD
                      </span>
                    ) : (
                      <span className="text-amber-700 font-semibold">Pending TG Review</span>
                    )}
                  </div>
                  {inspectPassTarget.hodDecidedAt && (
                    <div>
                      <span className="text-slate-400 block">HOD Approved (IST)</span>
                      <span className="font-mono text-emerald-700 font-semibold">
                        {formatIST(inspectPassTarget.hodDecidedAt)}
                      </span>
                    </div>
                  )}
                  {inspectPassTarget.expiresAt && (
                    <div>
                      <span className="text-slate-400 block">Valid Until (IST)</span>
                      <span className="font-mono font-semibold text-slate-700">
                        {formatIST(inspectPassTarget.expiresAt)}
                      </span>
                    </div>
                  )}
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
                {inspectPassTarget.status === 'PENDING_HOD' && (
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
                )}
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
