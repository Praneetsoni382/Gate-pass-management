import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  Shield,
  ShieldCheck,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from 'lucide-react';
import {
  changePasswordSchema,
  createGuardSchema,
  HodRefreshTarget,
  UserAccount,
} from '../../types';
import { authService, FIXED_HOD_EMAIL } from '../../services/authService';
import { generateTemporaryPassword } from '../../utils/idGenerator';
import { formatIST } from '../../utils/date';
import { formatUserErrorMessage } from '../../utils/errorMessage';
import { isResourceExhaustedActive, isResourceExhaustedError } from '../../firebase';
import { cacheInvalidationService, type SerializableQueryCursor } from '../../services/cache';

interface GuardsManagementViewProps {
  hodEmail: string;
  onDataMutated?: (domains?: HodRefreshTarget[]) => void | Promise<void>;
}

export const GuardsManagementView: React.FC<GuardsManagementViewProps> = ({
  hodEmail,
  onDataMutated,
}) => {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [loadedGuards, setLoadedGuards] = useState<UserAccount[]>([]);
  const [hasMoreGuards, setHasMoreGuards] = useState(false);
  const [loadingGuards, setLoadingGuards] = useState(true);
  const [loadingMoreGuards, setLoadingMoreGuards] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshCooldown, setRefreshCooldown] = useState(false);
  const refreshTimerRef = useRef<number | null>(null);
  const cursorRef = useRef<QueryDocumentSnapshot<DocumentData> | SerializableQueryCursor | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdCredentials, setCreatedCredentials] = useState<{
    fullName: string;
    email: string;
    password: string;
  } | null>(null);
  const [copiedCredentials, setCopiedCredentials] = useState(false);

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [togglingUid, setTogglingUid] = useState<string | null>(null);

  const [adminSdkConfigured, setAdminSdkConfigured] = useState(false);
  const [resetTarget, setResetTarget] = useState<UserAccount | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const loadGuards = useCallback(async (forceRefresh = false) => {
    if (forceRefresh && isResourceExhaustedActive()) {
      setLoadError(
        'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
      );
      return;
    }
    setLoadingGuards(true);
    setLoadError(null);
    try {
      const res = await authService.fetchGuardsPageForHOD({ pageSize: 50, forceRefresh });
      setLoadedGuards(res.guards);
      cursorRef.current = res.cursor ?? res.serializedCursor ?? null;
      setHasMoreGuards(res.hasMore);
    } catch (err: unknown) {
      setLoadError(
        isResourceExhaustedError(err)
          ? 'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
          : formatUserErrorMessage(err, 'Unable to load security guard accounts.')
      );
    } finally {
      setLoadingGuards(false);
    }
  }, []);

  useEffect(() => {
    void loadGuards(false);
  }, [loadGuards]);

  useEffect(() => {
    return cacheInvalidationService.subscribe((event) => {
      if (!event.fromSiblingTab) return;
      if (event.domains.some((d) => d === 'guards' || d === 'all')) {
        void loadGuards(true);
      }
    });
  }, [loadGuards]);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  const handleManualRefresh = async () => {
    if (loadingGuards || refreshCooldown) return;
    if (isResourceExhaustedActive()) {
      setLoadError(
        'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
      );
      return;
    }
    setRefreshCooldown(true);
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = window.setTimeout(() => {
      setRefreshCooldown(false);
      refreshTimerRef.current = null;
    }, 60_000);
    await loadGuards(true);
  };

  const handleLoadMoreGuards = async () => {
    if (loadingMoreGuards || !hasMoreGuards) return;
    if (isResourceExhaustedActive()) {
      setLoadError(
        'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
      );
      return;
    }
    setLoadingMoreGuards(true);
    setLoadError(null);
    try {
      let cursor = cursorRef.current;
      if (!cursor) {
        const firstPage = await authService.fetchGuardsPageForHOD({ pageSize: 50, forceRefresh: true });
        setLoadedGuards(firstPage.guards);
        cursor = firstPage.cursor ?? firstPage.serializedCursor ?? null;
        cursorRef.current = cursor;
        setHasMoreGuards(firstPage.hasMore);
        if (!cursor || !firstPage.hasMore) return;
      }

      const res = await authService.fetchGuardsPageForHOD({
        cursor,
        pageSize: 50,
      });
      setLoadedGuards(res.guards);
      cursorRef.current = res.cursor ?? res.serializedCursor ?? null;
      setHasMoreGuards(res.hasMore);
    } catch (err: unknown) {
      setLoadError(
        isResourceExhaustedError(err)
          ? 'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
          : formatUserErrorMessage(err, 'Unable to load more guard accounts.')
      );
    } finally {
      setLoadingMoreGuards(false);
    }
  };

  useEffect(() => {
    let active = true;
    authService
      .getRecoveryBackendStatus()
      .then((status) => {
        if (active) {
          setAdminSdkConfigured(Boolean(status.adminSdkConfigured));
        }
      })
      .catch(() => {
        if (active) setAdminSdkConfigured(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const guardUsers = useMemo(
    () =>
      [...loadedGuards].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
    [loadedGuards]
  );

  const handleGeneratePassword = () => {
    setPassword(generateTemporaryPassword());
    setShowPassword(true);
    setFormError(null);
  };

  const handleCreateGuard = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setActionError(null);
    setActionSuccess(null);
    setCopiedCredentials(false);

    const parsed = createGuardSchema.safeParse({
      fullName,
      email,
      password,
    });
    if (!parsed.success) {
      setFormError(parsed.error.errors[0]?.message || 'Please check the entered guard details.');
      return;
    }

    const cleanEmail = parsed.data.email.trim().toLowerCase();
    if (cleanEmail === hodEmail.trim().toLowerCase() || cleanEmail === FIXED_HOD_EMAIL) {
      setFormError('Guard email cannot match the HOD administrator email.');
      return;
    }

    setSubmitting(true);
    try {
      const created = await authService.createGuardAccountByHOD({
        fullName: parsed.data.fullName,
        email: cleanEmail,
        password: parsed.data.password,
      });

      setCreatedCredentials({
        fullName: created.fullName,
        email: created.email,
        password: parsed.data.password,
      });
      setFullName('');
      setEmail('');
      setPassword('');
      setShowPassword(false);
      await Promise.all([loadGuards(true), onDataMutated?.([])]);
    } catch (err: unknown) {
      setFormError(formatUserErrorMessage(err, 'Failed to create guard account.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyCredentials = async () => {
    if (!createdCredentials) return;
    const text = `SISTec Security Gate Guard Login\nName: ${createdCredentials.fullName}\nEmail: ${createdCredentials.email}\nPassword: ${createdCredentials.password}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCredentials(true);
      setTimeout(() => setCopiedCredentials(false), 2500);
    } catch {
      setFormError('Clipboard copy failed. Please copy the email and password manually.');
    }
  };

  const handleToggleStatus = async (guard: UserAccount) => {
    setActionError(null);
    setActionSuccess(null);
    const nextStatus = guard.accountStatus === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    setTogglingUid(guard.uid);
    try {
      await authService.toggleGuardAccountStatusByHOD({
        guardUid: guard.uid,
        guardName: guard.displayName,
        nextStatus,
      });
      setActionSuccess(
        `${guard.displayName} (${guard.loginId}) is now ${nextStatus === 'ACTIVE' ? 'Active' : 'Disabled'}.`
      );
      await Promise.all([loadGuards(true), onDataMutated?.([])]);
    } catch (err: unknown) {
      setActionError(formatUserErrorMessage(err, 'Failed to update guard account status.'));
    } finally {
      setTogglingUid(null);
    }
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setResetError(null);

    const parsedPwd = changePasswordSchema.safeParse({
      newPassword: resetPassword,
      confirmPassword: resetPassword,
    });
    if (!parsedPwd.success) {
      setResetError(
        parsedPwd.error.errors[0]?.message || 'Password does not meet security requirements.'
      );
      return;
    }

    setResetBusy(true);
    try {
      const res = await authService.resetGuardPasswordByHOD({
        guardUid: resetTarget.uid,
        newPassword: resetPassword,
      });
      setActionSuccess(
        `Password updated for ${resetTarget.displayName} (${res.email || resetTarget.loginId}). Active guard sessions were revoked.`
      );
      setResetTarget(null);
      setResetPassword('');
    } catch (err: unknown) {
      setResetError(formatUserErrorMessage(err, 'Failed to reset guard password.'));
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-black text-[#0b235a] text-lg sm:text-xl flex items-center gap-2">
            <Shield className="w-5 h-5 text-[#1768eb]" />
            <span>Security Guards</span>
          </h2>
          <p className="text-sm font-medium text-slate-600">
            Create gate security accounts for mobile QR pass verification and manage active access.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm text-slate-700 font-bold whitespace-nowrap tabular-nums">
            {guardUsers.length} Guard(s)
          </span>
          <button
            type="button"
            disabled={loadingGuards || refreshCooldown}
            onClick={() => void handleManualRefresh()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] rounded-xl text-xs font-extrabold transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingGuards ? 'animate-spin' : ''}`} />
            <span>
              {loadingGuards ? 'Loading…' : refreshCooldown ? 'Updated just now' : 'Refresh'}
            </span>
          </button>
        </div>
      </div>

      {/* Create Guard Form Card */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden max-w-2xl">
        <div className="px-6 py-4 bg-[#f4f7fc] border-b border-slate-200 flex items-center gap-2.5">
          <UserPlus className="w-5 h-5 text-[#1768eb]" />
          <h3 className="font-black text-base text-[#0b235a]">Create Guard Account</h3>
        </div>

        <form onSubmit={handleCreateGuard} className="p-6 space-y-4" noValidate>
          {formError && (
            <div className="bg-rose-50 border border-rose-200 text-rose-900 px-4 py-3 rounded-xl text-sm font-semibold flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-xs font-extrabold uppercase tracking-wider text-[#0b235a]">
              Guard Full Name
            </label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={100}
              value={fullName}
              onChange={(e) => {
                setFullName(e.target.value);
                setFormError(null);
              }}
              placeholder="e.g. Rajesh Kumar Singh"
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl text-sm font-medium outline-none focus:ring-2 focus:ring-[#1768eb]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-extrabold uppercase tracking-wider text-[#0b235a]">
              Guard Email Address
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setFormError(null);
              }}
              placeholder="e.g. maingate.guard@gmail.com"
              className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl text-sm font-medium outline-none focus:ring-2 focus:ring-[#1768eb]"
            />
            <p className="text-xs text-slate-500 font-medium">
              Use the guard&apos;s real email address (cannot end in @sistec.com, @tg.com, or match the HOD email).
            </p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="block text-xs font-extrabold uppercase tracking-wider text-[#0b235a]">
                Password
              </label>
              <button
                type="button"
                onClick={handleGeneratePassword}
                className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#1768eb] hover:underline"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Generate strong password</span>
              </button>
            </div>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                required
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setFormError(null);
                }}
                placeholder="8+ chars, uppercase, digit, special character"
                className="w-full px-3.5 py-2.5 pr-10 border border-slate-300 rounded-xl text-sm font-medium outline-none focus:ring-2 focus:ring-[#1768eb]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800"
                tabIndex={-1}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full sm:w-auto px-5 py-2.5 bg-[#1768eb] hover:bg-[#1255c7] disabled:opacity-60 text-white rounded-xl text-sm font-extrabold shadow-xs transition-colors inline-flex items-center justify-center gap-2"
          >
            <UserPlus className="w-4 h-4" />
            <span>{submitting ? 'Creating Guard Account…' : 'Create Guard Account'}</span>
          </button>
        </form>
      </div>

      {/* One-time Credentials Card (never stored in database) */}
      {createdCredentials && (
        <div className="bg-emerald-50 border-2 border-emerald-300 rounded-2xl p-5 max-w-2xl space-y-3 shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2 text-emerald-900">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
              <div>
                <h4 className="font-black text-base">
                  Guard Account Created — Share Credentials Once
                </h4>
                <p className="text-xs font-semibold text-emerald-800">
                  Copy and hand these login credentials to the guard now. The password is not stored in the database and cannot be viewed again.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setCreatedCredentials(null)}
              aria-label="Dismiss credentials card"
              className="p-1 text-emerald-700 hover:text-emerald-900"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="bg-white border border-emerald-200 rounded-xl p-4 space-y-1.5 text-sm font-mono">
            <div>
              <span className="text-slate-500">Name: </span>
              <span className="font-bold text-slate-900">{createdCredentials.fullName}</span>
            </div>
            <div>
              <span className="text-slate-500">Email: </span>
              <span className="font-bold text-slate-900">{createdCredentials.email}</span>
            </div>
            <div>
              <span className="text-slate-500">Password: </span>
              <span className="font-bold text-slate-900">{createdCredentials.password}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleCopyCredentials()}
            className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-extrabold transition-colors"
          >
            {copiedCredentials ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            <span>{copiedCredentials ? 'Copied Credentials' : 'Copy credentials'}</span>
          </button>
        </div>
      )}

      {actionSuccess && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-5 py-3.5 rounded-2xl text-sm font-semibold flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{actionSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionSuccess(null)}
            className="text-emerald-700 hover:text-emerald-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {actionError && (
        <div className="bg-rose-50 border border-rose-200 text-rose-900 px-5 py-3.5 rounded-2xl text-sm font-semibold flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-rose-700 hover:text-rose-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {loadError && (
        <div className="bg-rose-50 border border-rose-200 text-rose-900 px-5 py-3.5 rounded-2xl text-sm font-semibold flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => setLoadError(null)}
            className="text-rose-700 hover:text-rose-900"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Guards List Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {loadingGuards && guardUsers.length === 0 ? (
          <div className="p-12 text-center space-y-2 text-sm font-semibold text-slate-600">
            <RefreshCw className="w-8 h-8 text-blue-500 mx-auto animate-spin" />
            <p>Loading guard accounts…</p>
          </div>
        ) : guardUsers.length === 0 ? (
          <div className="p-12 text-center space-y-2 text-sm font-medium text-slate-600">
            <ShieldCheck className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="font-extrabold text-[#0b235a] text-base">
              No Security Guards Added Yet
            </p>
            <p>
              Use the form above to create login credentials for security gate personnel.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#f4f7fc] text-[#0b235a] text-[13px] font-extrabold uppercase tracking-wide border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3.5">Guard Name</th>
                  <th className="px-4 py-3.5">Email</th>
                  <th className="px-4 py-3.5">Status</th>
                  <th className="px-4 py-3.5">Created Date (IST)</th>
                  <th className="px-4 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-semibold text-slate-700">
                {guardUsers.map((guard) => {
                  const isActive = guard.accountStatus === 'ACTIVE';
                  const isBusy = togglingUid === guard.uid;
                  return (
                    <tr key={guard.uid} className="hover:bg-[#f8faff] transition-colors">
                      <td className="px-4 py-3.5 font-extrabold text-[#0b235a]">
                        {guard.displayName}
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs text-slate-700">
                        {guard.loginId}
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex px-2.5 py-1 rounded-full text-xs font-extrabold ${
                            isActive
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-800'
                          }`}
                        >
                          {isActive ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {formatIST(guard.createdAt)}
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleStatus(guard)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold transition-colors disabled:opacity-50 ${
                              isActive
                                ? 'bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200'
                                : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200'
                            }`}
                          >
                            {isActive ? (
                              <>
                                <UserX className="w-3.5 h-3.5" />
                                <span>{isBusy ? 'Updating…' : 'Disable'}</span>
                              </>
                            ) : (
                              <>
                                <UserCheck className="w-3.5 h-3.5" />
                                <span>{isBusy ? 'Updating…' : 'Enable'}</span>
                              </>
                            )}
                          </button>

                          {adminSdkConfigured && (
                            <button
                              type="button"
                              onClick={() => {
                                setResetTarget(guard);
                                setResetPassword('');
                                setResetError(null);
                                setShowResetPassword(false);
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold bg-slate-100 hover:bg-slate-200 text-[#0b235a] border border-slate-200 transition-colors"
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                              <span>Reset password</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            {hasMoreGuards && (
              <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between text-xs font-bold text-slate-600">
                <span className="tabular-nums">Loaded {guardUsers.length} guard account(s)</span>
                <button
                  type="button"
                  disabled={loadingMoreGuards}
                  onClick={() => void handleLoadMoreGuards()}
                  className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] font-extrabold disabled:opacity-50"
                >
                  {loadingMoreGuards ? 'Loading More…' : 'Load More'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Optional Server Password Reset Modal (only opened when server credentials are active) */}
      {resetTarget && adminSdkConfigured && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 bg-[#07266b] text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#FFBE16]" />
                <h3 className="font-extrabold text-sm">Reset Guard Password</h3>
              </div>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="p-1 text-blue-100 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleConfirmResetPassword} className="p-5 space-y-4">
              <div className="text-xs font-semibold text-slate-600">
                Setting a new password for{' '}
                <strong className="text-[#0b235a]">{resetTarget.displayName}</strong> (
                <span className="font-mono">{resetTarget.loginId}</span>).
              </div>

              {resetError && (
                <div className="bg-rose-50 border border-rose-200 text-rose-800 px-3.5 py-2.5 rounded-xl text-xs font-semibold">
                  {resetError}
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-extrabold uppercase text-[#0b235a]">
                    New Strong Password
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setResetPassword(generateTemporaryPassword());
                      setShowResetPassword(true);
                    }}
                    className="text-xs font-extrabold text-[#1768eb] hover:underline"
                  >
                    Generate
                  </button>
                </div>
                <div className="relative">
                  <input
                    type={showResetPassword ? 'text' : 'password'}
                    required
                    value={resetPassword}
                    onChange={(e) => setResetPassword(e.target.value)}
                    placeholder="8+ chars, uppercase, digit, special char"
                    className="w-full px-3.5 py-2.5 pr-10 border border-slate-300 rounded-xl text-sm font-medium outline-none focus:ring-2 focus:ring-[#1768eb]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowResetPassword((p) => !p)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-500"
                    tabIndex={-1}
                  >
                    {showResetPassword ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="px-4 py-2 border border-slate-300 rounded-xl text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resetBusy}
                  className="px-4 py-2 bg-[#1768eb] hover:bg-[#1255c7] disabled:opacity-50 text-white rounded-xl text-xs font-extrabold"
                >
                  {resetBusy ? 'Updating…' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
