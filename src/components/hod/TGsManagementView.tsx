import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import type { QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import {
  Search,
  Eye,
  X,
  Trash2,
  AlertTriangle,
  Users,
  CheckCircle2,
  UserPlus,
  RefreshCw,
} from 'lucide-react';
import {
  AcademicBatch,
  GatePassRequest,
  HodRefreshTarget,
  TGProfile,
  UserAccount,
} from '../../types';
import { buildTGVaultRecords, TGVaultRecord } from '../../utils/vaultHelpers';
import { authService } from '../../services/authService';
import { formatIST } from '../../utils/date';
import { ExcelImportModal } from './ExcelImportModal';
import { formatUserErrorMessage } from '../../utils/errorMessage';
import { isResourceExhaustedActive, isResourceExhaustedError } from '../../firebase';
import { cacheInvalidationService, type SerializableQueryCursor } from '../../services/cache';

const BULK_TG_CONFIRM_PHRASE = 'DELETE ALL TGS';

interface TGsManagementViewProps {
  tgDirectory: TGProfile[];
  batches: AcademicBatch[];
  allRequests?: GatePassRequest[];
  hodUid: string;
  hodName: string;
  onDataMutated?: (domains?: HodRefreshTarget[]) => void | Promise<void>;
}

export const TGsManagementView: React.FC<TGsManagementViewProps> = ({
  tgDirectory,
  batches,
  allRequests = [],
  hodUid,
  hodName,
  onDataMutated,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [activeVaultTG, setActiveVaultTG] = useState<TGVaultRecord | null>(null);
  const [isImportOpen, setIsImportOpen] = useState(false);

  const [loadedUsers, setLoadedUsers] = useState<UserAccount[]>([]);
  const [loadedProfiles, setLoadedProfiles] = useState<TGProfile[]>([]);
  const [hasMoreTgs, setHasMoreTgs] = useState(false);
  const [loadingTgs, setLoadingTgs] = useState(true);
  const [loadingMoreTgs, setLoadingMoreTgs] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshCooldown, setRefreshCooldown] = useState(false);
  const refreshTimerRef = useRef<number | null>(null);
  const cursorRef = useRef<QueryDocumentSnapshot<DocumentData> | SerializableQueryCursor | null>(null);

  // Permanent TG purge confirmation state
  const [purgeConfirmTarget, setPurgeConfirmTarget] = useState<TGVaultRecord | null>(null);
  const [purgeSubmitting, setPurgeSubmitting] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [purgeSuccess, setPurgeSuccess] = useState<string | null>(null);

  // Permanent bulk All-TGs purge confirmation state
  const [bulkPurgeModalOpen, setBulkPurgeModalOpen] = useState(false);
  const [bulkPurgeConfirmText, setBulkPurgeConfirmText] = useState('');
  const [bulkPurgeSubmitting, setBulkPurgeSubmitting] = useState(false);
  const [bulkPurgeError, setBulkPurgeError] = useState<string | null>(null);

  const loadTgs = useCallback(async (forceRefresh = false) => {
    if (forceRefresh && isResourceExhaustedActive()) {
      setLoadError(
        'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
      );
      return;
    }
    setLoadingTgs(true);
    setLoadError(null);
    try {
      const res = await authService.fetchTGsPageForHOD({ pageSize: 50, forceRefresh });
      setLoadedUsers(res.users);
      setLoadedProfiles(res.profiles);
      cursorRef.current = res.cursor ?? res.serializedCursor ?? null;
      setHasMoreTgs(res.hasMore);
    } catch (err: unknown) {
      setLoadError(
        isResourceExhaustedError(err)
          ? 'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
          : formatUserErrorMessage(err, 'Unable to load Teacher Guardian records.')
      );
    } finally {
      setLoadingTgs(false);
    }
  }, []);

  useEffect(() => {
    void loadTgs(false);
  }, [loadTgs]);

  useEffect(() => {
    return cacheInvalidationService.subscribe((event) => {
      if (!event.fromSiblingTab) return;
      if (
        event.domains.some(
          (d) => d === 'tgs' || d === 'tgDirectory' || d === 'tgProfiles' || d === 'all'
        )
      ) {
        void loadTgs(true);
      }
    });
  }, [loadTgs]);

  const handleLoadMoreTgs = async () => {
    if (loadingMoreTgs || !hasMoreTgs) return;
    if (isResourceExhaustedActive()) {
      setLoadError(
        'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
      );
      return;
    }
    setLoadingMoreTgs(true);
    setLoadError(null);
    try {
      let cursor = cursorRef.current;
      if (!cursor) {
        const firstPage = await authService.fetchTGsPageForHOD({ pageSize: 50, forceRefresh: true });
        setLoadedUsers(firstPage.users);
        setLoadedProfiles(firstPage.profiles);
        cursor = firstPage.cursor ?? firstPage.serializedCursor ?? null;
        cursorRef.current = cursor;
        setHasMoreTgs(firstPage.hasMore);
        if (!cursor || !firstPage.hasMore) return;
      }

      const res = await authService.fetchTGsPageForHOD({
        cursor,
        pageSize: 50,
      });
      setLoadedUsers(res.users);
      setLoadedProfiles(res.profiles);
      cursorRef.current = res.cursor ?? res.serializedCursor ?? null;
      setHasMoreTgs(res.hasMore);
    } catch (err: unknown) {
      setLoadError(
        isResourceExhaustedError(err)
          ? 'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
          : formatUserErrorMessage(err, 'Unable to load more Teacher Guardians.')
      );
    } finally {
      setLoadingMoreTgs(false);
    }
  };

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  const handleManualRefresh = async () => {
    if (loadingTgs || refreshCooldown) return;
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
    await Promise.all([loadTgs(true), onDataMutated?.(['tgs', 'counts'])]);
  };

  const tgRecords = useMemo(
    () => buildTGVaultRecords(loadedUsers, loadedProfiles, tgDirectory, batches),
    [loadedUsers, loadedProfiles, tgDirectory, batches]
  );

  const filteredTGs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tgRecords;
    return tgRecords.filter(
      (tg) =>
        tg.fullName.toLowerCase().includes(q) || tg.loginId.toLowerCase().includes(q)
    );
  }, [tgRecords, searchQuery]);

  const pendingTgRequestsCount = useMemo(
    () => allRequests.filter((r) => r.status === 'PENDING_TG').length,
    [allRequests]
  );

  const openVault = (tg: TGVaultRecord) => {
    setActiveVaultTG(tg);
    setPurgeConfirmTarget(null);
    setPurgeError(null);
  };

  const handleConfirmPurgeTG = async () => {
    if (!purgeConfirmTarget) return;
    setPurgeError(null);
    setPurgeSuccess(null);
    setPurgeSubmitting(true);

    try {
      const result = await authService.purgeTGAccountByHOD(purgeConfirmTarget.uid);
      const authSuffix = result.authDeleted
        ? 'Portal authentication credentials were also permanently removed.'
        : 'All TG portal records and directory references were deleted and login access is permanently blocked.';
      setPurgeSuccess(
        `Permanently purged ${purgeConfirmTarget.fullName} (${purgeConfirmTarget.loginId}) — removed ${result.purgedFirestoreDocs} record(s). ${authSuffix}`
      );
      setPurgeConfirmTarget(null);
      if (activeVaultTG?.uid === purgeConfirmTarget.uid) {
        setActiveVaultTG(null);
      }
      await Promise.all([loadTgs(true), onDataMutated?.(['tgs', 'counts'])]);
    } catch (err: unknown) {
      setPurgeError(
        formatUserErrorMessage(err, 'Failed to permanently purge TG account.')
      );
    } finally {
      setPurgeSubmitting(false);
    }
  };

  const handleConfirmPurgeAllTGs = async () => {
    if (bulkPurgeConfirmText.trim() !== BULK_TG_CONFIRM_PHRASE) {
      setBulkPurgeError(
        `Type "${BULK_TG_CONFIRM_PHRASE}" exactly to confirm permanent deletion of all Teacher Guardians.`
      );
      return;
    }

    setBulkPurgeError(null);
    setPurgeError(null);
    setPurgeSuccess(null);
    setBulkPurgeSubmitting(true);

    try {
      const result = await authService.purgeAllTGsByHOD();
      const authSuffix = result.authDeleted
        ? 'All TG sign-in credentials were also permanently removed.'
        : 'All TG portal records were deleted and sign-in access is permanently blocked.';
      setPurgeSuccess(
        `Permanently deleted all Teacher Guardians — removed ${result.purgedTgsCount} TG account(s), cleared ${result.purgedPendingRequestsCount} pending TG request(s), and deleted ${result.purgedFirestoreDocs} database record(s). ${authSuffix}`
      );
      setBulkPurgeModalOpen(false);
      setBulkPurgeConfirmText('');
      setActiveVaultTG(null);
      setPurgeConfirmTarget(null);
      await Promise.all([loadTgs(true), onDataMutated?.(['tgs', 'counts'])]);
    } catch (err: unknown) {
      setBulkPurgeError(
        formatUserErrorMessage(err, 'Failed to permanently delete all Teacher Guardian accounts.')
      );
    } finally {
      setBulkPurgeSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Filter Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-black text-[#0b235a] text-lg sm:text-xl">
            Teacher Guardians (TGs)
          </h2>
          <p className="text-sm font-medium text-slate-600">
            Manage provisioned TG accounts, inspect onboarding status, or permanently purge TG records.
          </p>
        </div>

        <div className="flex items-center gap-3 flex-1 sm:justify-end flex-wrap">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search TG name or institutional ID…"
              className="w-full text-sm font-medium pl-10 pr-3.5 py-2.5 border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <span className="text-sm text-slate-700 font-bold whitespace-nowrap tabular-nums">
            {filteredTGs.length} TG(s)
          </span>
          <button
            type="button"
            disabled={loadingTgs || refreshCooldown}
            onClick={() => void handleManualRefresh()}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] rounded-xl text-sm font-extrabold transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${loadingTgs ? 'animate-spin' : ''}`} />
            <span>
              {loadingTgs ? 'Loading…' : refreshCooldown ? 'Updated just now' : 'Refresh'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setIsImportOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-[#1768eb] hover:bg-[#1255c7] text-white rounded-xl text-sm font-extrabold shadow-xs transition-colors whitespace-nowrap"
          >
            <UserPlus className="w-4 h-4" />
            <span>Import TGs</span>
          </button>
          {tgRecords.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setBulkPurgeError(null);
                setBulkPurgeConfirmText('');
                setBulkPurgeModalOpen(true);
              }}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-sm font-extrabold transition-colors whitespace-nowrap"
              title={`Permanently delete all ${tgRecords.length} Teacher Guardian account(s)`}
            >
              <Trash2 className="w-4 h-4" />
              <span>Delete All TGs</span>
            </button>
          )}
        </div>
      </div>

      {purgeSuccess && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 px-5 py-4 rounded-2xl text-sm font-semibold flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <span>{purgeSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setPurgeSuccess(null)}
            className="text-emerald-700 hover:text-emerald-900 p-1"
            aria-label="Dismiss purge confirmation"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {purgeError && !activeVaultTG && (
        <div className="bg-rose-50 border border-rose-200 text-rose-900 px-5 py-4 rounded-2xl text-sm font-semibold flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <span>{purgeError}</span>
          </div>
          <button
            type="button"
            onClick={() => setPurgeError(null)}
            className="text-rose-700 hover:text-rose-900 p-1"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {loadError && (
        <div className="bg-rose-50 border border-rose-200 text-rose-900 px-5 py-4 rounded-2xl text-sm font-semibold flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={() => setLoadError(null)}
            className="text-rose-700 hover:text-rose-900 p-1"
            aria-label="Dismiss error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* TGs Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {loadingTgs && filteredTGs.length === 0 ? (
          <div className="p-12 text-center space-y-2 text-sm font-semibold text-slate-600">
            <RefreshCw className="w-8 h-8 text-blue-500 mx-auto animate-spin" />
            <p>Loading Teacher Guardians…</p>
          </div>
        ) : filteredTGs.length === 0 ? (
          <div className="p-12 text-center space-y-2 text-sm font-medium text-slate-600">
            <Users className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="font-extrabold text-[#0b235a] text-base">No Teacher Guardians found</p>
            <p>
              Use <strong>Import TGs</strong> above to upload an Excel (.xlsx / .csv) roster and provision TG accounts.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#f4f7fc] text-[#0b235a] text-[13px] font-extrabold uppercase tracking-wide border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3.5">TG Name</th>
                  <th className="px-4 py-3.5">Institutional Login ID</th>
                  <th className="px-4 py-3.5">Account Status</th>
                  <th className="px-4 py-3.5">Profile Completion</th>
                  <th className="px-4 py-3.5">Contact Number</th>
                  <th className="px-4 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-semibold text-slate-700">
                {filteredTGs.map((tg) => (
                  <tr key={tg.uid} className="hover:bg-[#f8faff] transition-colors">
                    <td className="px-4 py-3.5 font-extrabold text-[#0b235a]">{tg.fullName}</td>
                    <td className="px-4 py-3.5 font-mono font-bold text-[#1768eb]">
                      {tg.loginId}
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={
                          tg.accountStatus === 'ACTIVE'
                            ? 'text-emerald-700 font-extrabold'
                            : 'text-rose-700 font-extrabold'
                        }
                      >
                        {tg.accountStatus}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={
                          tg.profileCompleted
                            ? 'text-emerald-700 font-extrabold'
                            : 'text-amber-700 font-extrabold'
                        }
                      >
                        {tg.profileStatusLabel}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 font-mono">
                      <span
                        className={
                          tg.contactNumber === 'Pending'
                            ? 'text-amber-700 font-sans font-extrabold'
                            : 'text-slate-800 font-bold'
                        }
                      >
                        {tg.contactNumber}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openVault(tg)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0b235a] hover:bg-[#1768eb] text-white rounded-xl text-xs font-extrabold transition-colors whitespace-nowrap"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View Vault</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPurgeError(null);
                            setPurgeConfirmTarget(tg);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-2 border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-extrabold transition-colors whitespace-nowrap"
                          title={`Permanently purge ${tg.fullName}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Purge</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {hasMoreTgs && (
              <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between text-xs font-bold text-slate-600">
                <span className="tabular-nums">
                  Loaded {loadedUsers.length} Teacher Guardian(s)
                </span>
                <button
                  type="button"
                  disabled={loadingMoreTgs}
                  onClick={() => void handleLoadMoreTgs()}
                  className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] font-extrabold disabled:opacity-50"
                >
                  {loadingMoreTgs ? 'Loading More…' : 'Load More'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Standalone Row Purge Confirmation Modal (when triggered directly from table) */}
      {purgeConfirmTarget && !activeVaultTG && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-rose-200">
            <div className="bg-rose-700 text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Trash2 className="w-5 h-5" />
                <h3 className="font-extrabold text-lg">Confirm Permanent TG Purge</h3>
              </div>
              <button
                type="button"
                onClick={() => setPurgeConfirmTarget(null)}
                disabled={purgeSubmitting}
                className="p-1.5 rounded-lg text-rose-100 hover:text-white hover:bg-rose-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-sm">
              <p className="font-bold text-slate-900 text-base">
                Permanently delete <span className="text-rose-700">{purgeConfirmTarget.fullName}</span>{' '}
                (<span className="font-mono">{purgeConfirmTarget.loginId}</span>)?
              </p>
              <p className="text-slate-600 font-medium leading-relaxed">
                This action irreversibly deletes this Teacher Guardian from the database — removing their user account, roster invite, TG profile, TG directory listing, and any pending TG queue items. They will no longer exist inside the application.
              </p>
              {purgeError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl flex items-start gap-2 font-semibold">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{purgeError}</span>
                </div>
              )}
              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={purgeSubmitting}
                  onClick={() => setPurgeConfirmTarget(null)}
                  className="px-4 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-xl font-bold"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={purgeSubmitting}
                  onClick={handleConfirmPurgeTG}
                  className="px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white rounded-xl font-extrabold disabled:opacity-50"
                >
                  {purgeSubmitting ? 'Purging…' : 'Confirm Permanent Purge'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TG View Vault Modal */}
      {activeVaultTG && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl border border-slate-200 my-6 flex flex-col">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div>
                <h3 className="font-extrabold text-lg">Teacher Guardian Vault</h3>
                <p className="text-xs text-slate-300 font-mono font-bold">
                  {activeVaultTG.loginId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActiveVaultTG(null);
                  setPurgeConfirmTarget(null);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-6 overflow-y-auto max-h-[78vh] text-sm">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pb-4 border-b border-slate-200">
                <div className="space-y-2.5">
                  <div className="font-extrabold text-[#0b235a]">TG Identity &amp; Status</div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">TG Name</span>
                    <span className="font-extrabold text-slate-900">{activeVaultTG.fullName}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Institutional Login ID</span>
                    <span className="font-mono font-bold text-blue-700">
                      {activeVaultTG.loginId}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Account Status</span>
                    <span className="font-bold text-slate-900">
                      {activeVaultTG.accountStatus}
                    </span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-slate-500">Profile Registration</span>
                    <span
                      className={`font-bold ${
                        activeVaultTG.profileCompleted
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {activeVaultTG.profileStatusLabel}
                    </span>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="font-extrabold text-[#0b235a]">Contact &amp; Credentials</div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Contact Number</span>
                    <span
                      className={`font-mono font-bold ${
                        activeVaultTG.contactNumber === 'Pending'
                          ? 'text-amber-700 font-sans'
                          : 'text-slate-900'
                      }`}
                    >
                      {activeVaultTG.contactNumber}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Password Status</span>
                    <span
                      className={`font-bold ${
                        activeVaultTG.mustChangePassword
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {activeVaultTG.passwordStatusLabel}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Provisioned Batches</span>
                    <span className="font-bold text-slate-800">
                      {activeVaultTG.assignedBatchNames.length > 0
                        ? activeVaultTG.assignedBatchNames.join(', ')
                        : 'Pending'}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100 gap-2">
                    <span className="text-slate-500 shrink-0">Recovery Email</span>
                    <span
                      className={`font-mono text-right ${
                        activeVaultTG.recoveryEmailVerified
                          ? 'text-emerald-700 font-bold'
                          : 'text-amber-700 font-sans font-bold'
                      }`}
                    >
                      {activeVaultTG.recoveryEmailVerified
                        ? `Verified (${activeVaultTG.recoveryEmailMasked})`
                        : 'Pending'}
                    </span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-slate-500">Provisioned On</span>
                    <span className="font-mono font-semibold text-slate-700">
                      {formatIST(activeVaultTG.createdAt)}
                    </span>
                  </div>
                </div>
              </div>

              {/* Permanent TG Purge (HOD Administration) */}
              <div className="pt-2 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="font-extrabold text-rose-800 text-base">
                      Permanently Purge TG Account
                    </div>
                    <p className="text-slate-600 font-medium">
                      Permanently removes this Teacher Guardian&apos;s user record, invite, TG profile, and directory entry from the database so they no longer exist inside the application.
                    </p>
                  </div>
                  {!purgeConfirmTarget && (
                    <button
                      type="button"
                      onClick={() => {
                        setPurgeConfirmTarget(activeVaultTG);
                        setPurgeError(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 border border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100 rounded-xl font-extrabold whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Purge TG Account</span>
                    </button>
                  )}
                </div>

                {purgeError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl flex items-start gap-2 font-semibold">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>{purgeError}</span>
                  </div>
                )}

                {purgeConfirmTarget && purgeConfirmTarget.uid === activeVaultTG.uid && (
                  <div className="p-4 bg-rose-50 border border-rose-300 rounded-xl space-y-3">
                    <div className="font-extrabold text-rose-900">
                      Confirm Permanent Purge of {purgeConfirmTarget.fullName} ({purgeConfirmTarget.loginId})
                    </div>
                    <p className="text-rose-800 font-medium">
                      This will permanently delete all portal records and directory assignments for this Teacher Guardian and remove their institutional sign-in access. This cannot be undone.
                    </p>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        disabled={purgeSubmitting}
                        onClick={() => setPurgeConfirmTarget(null)}
                        className="px-3.5 py-2 border border-slate-300 bg-white text-slate-700 rounded-xl font-bold"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={purgeSubmitting}
                        onClick={handleConfirmPurgeTG}
                        className="px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white rounded-xl font-extrabold disabled:opacity-50"
                      >
                        {purgeSubmitting ? 'Purging…' : 'Confirm Permanent Purge'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Bulk All-TGs Permanent Deletion Confirmation Modal */}
      {bulkPurgeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-rose-200">
            <div className="bg-rose-700 text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Trash2 className="w-5 h-5" />
                <h3 className="font-extrabold text-lg">Confirm Permanent All-TG Deletion</h3>
              </div>
              <button
                type="button"
                disabled={bulkPurgeSubmitting}
                onClick={() => setBulkPurgeModalOpen(false)}
                className="p-1.5 rounded-lg text-rose-100 hover:text-white hover:bg-rose-800 disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-sm">
              <p className="font-bold text-slate-900 text-base">
                Permanently delete all{' '}
                <span className="text-rose-700">{tgRecords.length} Teacher Guardian(s)</span>?
              </p>

              <div className="grid grid-cols-2 gap-3 bg-rose-50/70 border border-rose-200 rounded-xl p-3.5 text-xs">
                <div>
                  <span className="text-rose-700 font-bold block">TGs to Remove</span>
                  <span className="text-xl font-black text-rose-900 tabular-nums">
                    {tgRecords.length}
                  </span>
                </div>
                <div>
                  <span className="text-rose-700 font-bold block">Pending TG Queue to Clear</span>
                  <span className="text-xl font-black text-rose-900 tabular-nums">
                    {pendingTgRequestsCount}
                  </span>
                </div>
              </div>

              <p className="text-slate-600 font-medium leading-relaxed">
                This irreversibly deletes every Teacher Guardian account from the portal — including
                their sign-in credentials, passwords, roster invites, TG profiles, directory
                listings, notification devices, and any stuck pending TG queue requests. Student
                accounts, completed gate passes, and the HOD administrator account remain untouched.
              </p>

              <div className="space-y-1.5">
                <label
                  htmlFor="tgs-view-bulk-purge-confirm"
                  className="block text-xs font-extrabold text-slate-800"
                >
                  Type{' '}
                  <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded border border-slate-300 text-rose-700">
                    {BULK_TG_CONFIRM_PHRASE}
                  </span>{' '}
                  to confirm:
                </label>
                <input
                  id="tgs-view-bulk-purge-confirm"
                  type="text"
                  value={bulkPurgeConfirmText}
                  disabled={bulkPurgeSubmitting}
                  onChange={(e) => setBulkPurgeConfirmText(e.target.value)}
                  placeholder={BULK_TG_CONFIRM_PHRASE}
                  className="w-full px-3.5 py-2.5 border border-rose-300 rounded-xl bg-white text-slate-900 font-bold outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>

              {bulkPurgeError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl flex items-start gap-2 font-semibold">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{bulkPurgeError}</span>
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={bulkPurgeSubmitting}
                  onClick={() => {
                    setBulkPurgeModalOpen(false);
                    setBulkPurgeConfirmText('');
                    setBulkPurgeError(null);
                  }}
                  className="px-4 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-xl font-bold"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    bulkPurgeSubmitting ||
                    bulkPurgeConfirmText.trim() !== BULK_TG_CONFIRM_PHRASE
                  }
                  onClick={handleConfirmPurgeAllTGs}
                  className="px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white rounded-xl font-extrabold disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {bulkPurgeSubmitting ? 'Deleting All TGs…' : 'Confirm Delete All TGs'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ExcelImportModal
        isOpen={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        batches={batches}
        existingUsers={loadedUsers}
        hodUid={hodUid}
        hodName={hodName}
        lockedRole="TG"
        onImportComplete={() => {
          void Promise.all([loadTgs(true), onDataMutated?.(['tgs', 'counts'])]);
        }}
      />
    </div>
  );
};
