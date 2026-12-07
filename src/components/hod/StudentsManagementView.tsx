import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import type { QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import {
  Search,
  Eye,
  X,
  Trash2,
  AlertTriangle,
  GraduationCap,
  CheckCircle2,
  UserPlus,
  RefreshCw,
} from 'lucide-react';
import {
  AcademicBatch,
  AccountInvite,
  GatePassRequest,
  HodRefreshTarget,
  StudentProfile,
  TGProfile,
  UserAccount,
} from '../../types';
import {
  buildStudentVaultRecords,
  normalizeBatchMatch,
  StudentVaultRecord,
} from '../../utils/vaultHelpers';
import { authService, HodStudentsPageResult } from '../../services/authService';
import { formatIST } from '../../utils/date';
import { ExcelImportModal } from './ExcelImportModal';
import { formatUserErrorMessage } from '../../utils/errorMessage';
import { isResourceExhaustedActive, isResourceExhaustedError } from '../../firebase';
import {
  cacheInvalidationService,
  firestoreCacheService,
  type SerializableQueryCursor,
} from '../../services/cache';
import { StudentPhoto } from '../common/StudentPhoto';

interface StudentsManagementViewProps {
  batches: AcademicBatch[];
  tgs?: TGProfile[];
  allRequests?: GatePassRequest[];
  hodUid: string;
  hodName: string;
  onDataMutated?: (domains?: HodRefreshTarget[]) => void | Promise<void>;
}

export const StudentsManagementView: React.FC<StudentsManagementViewProps> = ({
  batches,
  tgs = [],
  allRequests = [],
  hodUid,
  hodName,
  onDataMutated,
}) => {
  const [selectedBatchId, setSelectedBatchId] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeVaultStudent, setActiveVaultStudent] = useState<StudentVaultRecord | null>(null);
  const [isImportOpen, setIsImportOpen] = useState(false);

  const [loadedUsers, setLoadedUsers] = useState<UserAccount[]>([]);
  const [loadedInvites, setLoadedInvites] = useState<AccountInvite[]>([]);
  const [loadedProfiles, setLoadedProfiles] = useState<StudentProfile[]>([]);
  const [hasMoreStudents, setHasMoreStudents] = useState(false);
  const [loadingStudents, setLoadingStudents] = useState(true);
  const [loadingMoreStudents, setLoadingMoreStudents] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profilesWarning, setProfilesWarning] = useState(false);
  const [searchData, setSearchData] = useState<HodStudentsPageResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [refreshCooldown, setRefreshCooldown] = useState(false);
  const refreshTimerRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);
  const cursorRef = useRef<QueryDocumentSnapshot<DocumentData> | SerializableQueryCursor | null>(null);

  const [batchCounts, setBatchCounts] = useState<Map<string, number>>(new Map());

  // Permanent single-student purge state
  const [purgeConfirmTarget, setPurgeConfirmTarget] = useState<StudentVaultRecord | null>(null);
  const [purgeSubmitting, setPurgeSubmitting] = useState(false);
  const [purgeError, setPurgeError] = useState<string | null>(null);
  const [purgeSuccess, setPurgeSuccess] = useState<string | null>(null);

  // Permanent whole-batch purge state
  const [batchPurgeTarget, setBatchPurgeTarget] = useState<AcademicBatch | null>(null);
  const [batchPurgeImpact, setBatchPurgeImpact] = useState<{
    studentsCount: number;
    requestsCount: number;
  }>({ studentsCount: 0, requestsCount: 0 });
  const [batchPurgeConfirmText, setBatchPurgeConfirmText] = useState('');
  const [batchPurgeSubmitting, setBatchPurgeSubmitting] = useState(false);
  const [batchPurgeError, setBatchPurgeError] = useState<string | null>(null);

  // HOD Teacher Guardian reassignment state (per-student & bulk orphan repair)
  const [vaultReassignTgUid, setVaultReassignTgUid] = useState('');
  const [bulkReassignTgUid, setBulkReassignTgUid] = useState('');
  const [reassignSubmitting, setReassignSubmitting] = useState(false);
  const [reassignError, setReassignError] = useState<string | null>(null);

  const effectiveBatchId =
    selectedBatchId === 'ALL'
      ? 'ALL'
      : selectedBatchId && batches.some((b) => b.id === selectedBatchId)
        ? selectedBatchId
        : 'ALL';

  const selectedBatch =
    effectiveBatchId === 'ALL'
      ? undefined
      : batches.find((b) => b.id === effectiveBatchId);

  const loadBatchCounts = useCallback(
    async (forceRefresh = false) => {
      if (isResourceExhaustedActive()) return;
      try {
        const counts = await authService.fetchBatchStudentCountsForHOD(batches, forceRefresh);
        setBatchCounts(counts);
      } catch (err: unknown) {
        setLoadError((prev) =>
          prev ||
          (isResourceExhaustedError(err)
            ? 'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
            : formatUserErrorMessage(err, 'Unable to load batch counts.'))
        );
      }
    },
    [batches]
  );

  const loadStudents = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh && isResourceExhaustedActive()) {
        setLoadError(
          'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
        );
        return;
      }
      const seq = ++loadSeqRef.current;
      cursorRef.current = null;
      setHasMoreStudents(false);
      setLoadingStudents(true);
      setLoadError(null);
      try {
        const res = await authService.fetchStudentsPageForHOD({
          batchId: effectiveBatchId,
          pageSize: 50,
          forceRefresh,
        });
        if (seq !== loadSeqRef.current) return;
        setLoadedUsers(res.users);
        setLoadedInvites(res.invites);
        setLoadedProfiles(res.profiles);
        setProfilesWarning(Boolean(res.profilesUnavailable));
        cursorRef.current = res.cursor ?? res.serializedCursor ?? null;
        setHasMoreStudents(res.hasMore);
      } catch (err: unknown) {
        if (seq !== loadSeqRef.current) return;
        setLoadError(
          isResourceExhaustedError(err)
            ? 'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
            : formatUserErrorMessage(err, 'Unable to load student records right now.')
        );
      } finally {
        if (seq === loadSeqRef.current) {
          setLoadingStudents(false);
        }
      }
    },
    [effectiveBatchId]
  );

  useEffect(() => {
    if (!hodUid) return;
    let active = true;
    void firestoreCacheService
      .getUiPref<string>(hodUid, 'studentsSelectedBatch', 'ALL')
      .then((savedBatch) => {
        if (active && savedBatch) setSelectedBatchId(savedBatch);
      });
    return () => {
      active = false;
    };
  }, [hodUid]);

  useEffect(() => {
    if (!hodUid) return;
    void firestoreCacheService.setUiPref(hodUid, 'studentsSelectedBatch', selectedBatchId);
  }, [hodUid, selectedBatchId]);

  useEffect(() => {
    void loadStudents(false);
  }, [loadStudents]);

  useEffect(() => {
    void loadBatchCounts(false);
  }, [loadBatchCounts]);

  useEffect(() => {
    return cacheInvalidationService.subscribe((event) => {
      if (!event.fromSiblingTab) return;
      if (
        event.domains.some(
          (d) => d === 'students' || d === 'batches' || d === 'studentProfiles' || d === 'all'
        )
      ) {
        void loadStudents(true);
        void loadBatchCounts(true);
      }
    });
  }, [loadStudents, loadBatchCounts]);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  const handleLoadMoreStudents = async () => {
    if (loadingMoreStudents || !hasMoreStudents) return;
    if (isResourceExhaustedActive()) {
      setLoadError(
        'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
      );
      return;
    }
    const seq = loadSeqRef.current;
    setLoadingMoreStudents(true);
    setLoadError(null);
    try {
      let cursor = cursorRef.current;
      if (!cursor) {
        const firstPage = await authService.fetchStudentsPageForHOD({
          batchId: effectiveBatchId,
          pageSize: 50,
          forceRefresh: true,
        });
        if (seq !== loadSeqRef.current) return;
        setLoadedUsers(firstPage.users);
        setLoadedInvites(firstPage.invites);
        setLoadedProfiles(firstPage.profiles);
        setProfilesWarning(Boolean(firstPage.profilesUnavailable));
        cursor = firstPage.cursor ?? firstPage.serializedCursor ?? null;
        cursorRef.current = cursor;
        setHasMoreStudents(firstPage.hasMore);
        if (!cursor || !firstPage.hasMore) return;
      }

      const res = await authService.fetchStudentsPageForHOD({
        batchId: effectiveBatchId,
        cursor,
        pageSize: 50,
      });
      if (seq !== loadSeqRef.current) return;
      setLoadedUsers(res.users);
      setLoadedInvites(res.invites);
      setLoadedProfiles(res.profiles);
      setProfilesWarning(Boolean(res.profilesUnavailable));
      cursorRef.current = res.cursor ?? res.serializedCursor ?? null;
      setHasMoreStudents(res.hasMore);
    } catch (err: unknown) {
      if (seq === loadSeqRef.current) {
        setLoadError(
          isResourceExhaustedError(err)
            ? 'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
            : formatUserErrorMessage(err, 'Unable to load more students right now.')
        );
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoadingMoreStudents(false);
      }
    }
  };

  const handleManualRefresh = async () => {
    if (loadingStudents || refreshCooldown) return;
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
    await Promise.all([loadStudents(true), loadBatchCounts(true), onDataMutated?.(['counts'])]);
  };

  // Server-backed search: the table only holds one page (50) at a time, so typing 3+ characters
  // in the search box looks up the cached student roster and fetches up to 20 matching profiles.
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 3) {
      setSearchData(null);
      setSearching(false);
      return;
    }
    if (isResourceExhaustedActive()) {
      setSearching(false);
      setLoadError(
        'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
      );
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      authService
        .searchStudentsForHOD({ term: q, batchId: effectiveBatchId, maxResults: 20 })
        .then((res) => {
          if (!cancelled) setSearchData(res);
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setSearchData(null);
            setLoadError(
              isResourceExhaustedError(err)
                ? 'Daily database limit reached. Core gate pass approvals continue; admin views resume automatically after the daily reset.'
                : formatUserErrorMessage(err, 'Unable to search students right now.')
            );
          }
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 700);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [searchQuery, effectiveBatchId]);

  const mergedSource = useMemo(() => {
    if (!searchData) {
      return { users: loadedUsers, invites: loadedInvites, profiles: loadedProfiles };
    }
    const users = new Map<string, UserAccount>();
    const invites = new Map<string, AccountInvite>();
    const profiles = new Map<string, StudentProfile>();
    [...loadedUsers, ...searchData.users].forEach((u) => users.set(u.uid, u));
    [...loadedInvites, ...searchData.invites].forEach((i) => invites.set(i.id, i));
    [...loadedProfiles, ...searchData.profiles].forEach((p) => profiles.set(p.uid, p));
    return {
      users: Array.from(users.values()),
      invites: Array.from(invites.values()),
      profiles: Array.from(profiles.values()),
    };
  }, [loadedUsers, loadedInvites, loadedProfiles, searchData]);

  const allStudentRecords = useMemo(
    () =>
      buildStudentVaultRecords(
        mergedSource.users,
        mergedSource.invites,
        mergedSource.profiles,
        batches
      ),
    [mergedSource, batches]
  );

  const totalBatchesStudentCount = useMemo(() => {
    let sum = 0;
    batchCounts.forEach((v) => {
      sum += v;
    });
    return sum || allStudentRecords.length;
  }, [batchCounts, allStudentRecords.length]);

  const selectedBatchStudents = useMemo(() => {
    if (!selectedBatch) return allStudentRecords;
    const targetNorm = normalizeBatchMatch(selectedBatch.name);
    return allStudentRecords.filter(
      (s) =>
        s.batchId === selectedBatch.id ||
        (targetNorm !== '' && normalizeBatchMatch(s.batchName) === targetNorm)
    );
  }, [allStudentRecords, selectedBatch]);

  useEffect(() => {
    if (!batchPurgeTarget) return;
    let cancelled = false;
    const targetNorm = normalizeBatchMatch(batchPurgeTarget.name);
    const fallbackStudents = batchCounts.get(batchPurgeTarget.id) ?? selectedBatchStudents.length;
    const fallbackReqs = allRequests.filter(
      (r) => targetNorm !== '' && normalizeBatchMatch(r.academicBatch || '') === targetNorm
    ).length;
    setBatchPurgeImpact({ studentsCount: fallbackStudents, requestsCount: fallbackReqs });
    void authService
      .fetchBatchPurgeImpactForHOD(batchPurgeTarget)
      .then((impact) => {
        if (!cancelled) setBatchPurgeImpact(impact);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [batchPurgeTarget, batchCounts, selectedBatchStudents.length, allRequests]);

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allStudentRecords.filter((s) => {
      if (selectedBatch) {
        const matchesById = s.batchId === selectedBatch.id;
        const matchesByName =
          normalizeBatchMatch(s.batchName) === normalizeBatchMatch(selectedBatch.name);
        if (!matchesById && !matchesByName) return false;
      }
      if (!q) return true;
      return (
        s.fullName.toLowerCase().includes(q) ||
        s.loginId.toLowerCase().includes(q) ||
        s.branch.toLowerCase().includes(q) ||
        s.batchName.toLowerCase().includes(q)
      );
    });
  }, [allStudentRecords, selectedBatch, searchQuery]);

  const activeTgIdSet = useMemo(() => new Set(tgs.map((t) => t.uid)), [tgs]);

  const studentsWithUnavailableTg = useMemo(
    () =>
      filteredStudents.filter(
        (s) =>
          s.profileCompleted &&
          (!s.assignedTgUid || !activeTgIdSet.has(s.assignedTgUid))
      ),
    [filteredStudents, activeTgIdSet]
  );

  useEffect(() => {
    if (tgs.length === 0) {
      setBulkReassignTgUid('');
      return;
    }
    if (!bulkReassignTgUid || !activeTgIdSet.has(bulkReassignTgUid)) {
      setBulkReassignTgUid(tgs[0].uid);
    }
  }, [tgs, bulkReassignTgUid, activeTgIdSet]);

  const openVault = (student: StudentVaultRecord) => {
    setActiveVaultStudent(student);
    setPurgeConfirmTarget(null);
    setPurgeError(null);
    setReassignError(null);
    const currentValid =
      student.assignedTgUid && activeTgIdSet.has(student.assignedTgUid)
        ? student.assignedTgUid
        : tgs[0]?.uid || '';
    setVaultReassignTgUid(currentValid);
  };

  const applyLocalTgReassignment = (
    studentUids: string[],
    assignedTgUid: string,
    assignedTgName: string
  ) => {
    const uidSet = new Set(studentUids);
    const patchProfile = (p: StudentProfile): StudentProfile =>
      uidSet.has(p.uid) ? { ...p, assignedTgUid, assignedTgName } : p;

    setLoadedProfiles((prev) => prev.map(patchProfile));
    setSearchData((prev) =>
      prev ? { ...prev, profiles: prev.profiles.map(patchProfile) } : prev
    );
    setActiveVaultStudent((prev) =>
      prev && uidSet.has(prev.uid) ? { ...prev, assignedTgUid, assignedTgName } : prev
    );
  };

  const handleReassignStudentTGs = async (studentUids: string[], newTgUid: string) => {
    if (reassignSubmitting || studentUids.length === 0 || !newTgUid) return;
    setReassignError(null);
    setPurgeSuccess(null);
    setReassignSubmitting(true);

    try {
      const res = await authService.reassignStudentsTGByHOD({
        studentUids,
        newTgUid,
      });
      applyLocalTgReassignment(studentUids, res.assignedTgUid, res.assignedTgName);
      setPurgeSuccess(
        `Reassigned ${res.updatedCount} student(s) to Teacher Guardian ${res.assignedTgName}. They can submit gate pass requests immediately.`
      );
      await loadStudents(true);
    } catch (err: unknown) {
      setReassignError(
        formatUserErrorMessage(err, 'Failed to reassign Teacher Guardian.')
      );
    } finally {
      setReassignSubmitting(false);
    }
  };

  const handleConfirmPurgeStudent = async () => {
    if (!purgeConfirmTarget) return;
    setPurgeError(null);
    setPurgeSuccess(null);
    setPurgeSubmitting(true);

    try {
      const result = await authService.purgeStudentAccountByHOD(purgeConfirmTarget.uid);
      const authSuffix = result.authDeleted
        ? 'Portal authentication credentials were also permanently removed.'
        : 'All portal records were deleted and login access is permanently blocked.';
      setPurgeSuccess(
        `Permanently purged ${purgeConfirmTarget.fullName} (${purgeConfirmTarget.loginId}) — removed ${result.purgedFirestoreDocs} record(s). ${authSuffix}`
      );
      setPurgeConfirmTarget(null);
      if (activeVaultStudent?.uid === purgeConfirmTarget.uid) {
        setActiveVaultStudent(null);
      }
      await Promise.all([loadStudents(true), loadBatchCounts(true), onDataMutated?.(['counts'])]);
    } catch (err: unknown) {
      setPurgeError(
        formatUserErrorMessage(err, 'Failed to permanently purge student account.')
      );
    } finally {
      setPurgeSubmitting(false);
    }
  };

  const handleConfirmPurgeBatch = async () => {
    if (!batchPurgeTarget) return;
    if (batchPurgeConfirmText.trim() !== batchPurgeTarget.name.trim()) {
      setBatchPurgeError(`Type "${batchPurgeTarget.name}" exactly to confirm permanent batch purge.`);
      return;
    }

    setBatchPurgeError(null);
    setPurgeError(null);
    setPurgeSuccess(null);
    setBatchPurgeSubmitting(true);

    try {
      const result = await authService.purgeBatchAndAllStudentsByHOD(batchPurgeTarget.id);
      const authSuffix = result.authDeleted
        ? 'All student sign-in credentials were also permanently removed.'
        : 'All student records were deleted and sign-in access is permanently blocked.';
      setPurgeSuccess(
        `Permanently purged batch "${result.batchName}" — removed ${result.purgedStudentsCount} student(s), ${result.purgedRequestsCount} gate pass record(s), and ${result.purgedFirestoreDocs} database record(s). ${authSuffix}`
      );
      setBatchPurgeTarget(null);
      setBatchPurgeConfirmText('');
      setActiveVaultStudent(null);
      setPurgeConfirmTarget(null);
      setSelectedBatchId('ALL');
      await Promise.all([
        loadStudents(true),
        loadBatchCounts(true),
        onDataMutated?.(['batches', 'tgs', 'counts']),
      ]);
    } catch (err: unknown) {
      setBatchPurgeError(
        formatUserErrorMessage(err, 'Failed to permanently purge academic batch.')
      );
    } finally {
      setBatchPurgeSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Top Batch Selection & Search Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1.5 flex-1 max-w-xs">
          <label
            htmlFor="student-batch-select"
            className="block text-sm font-extrabold text-[#0b235a]"
          >
            Select Academic Batch
          </label>
          <select
            id="student-batch-select"
            value={effectiveBatchId}
            onChange={(e) => {
              setSelectedBatchId(e.target.value);
            }}
            className="w-full text-sm px-3.5 py-2.5 border border-slate-300 rounded-xl bg-white font-bold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="ALL">
              All Academic Batches ({totalBatchesStudentCount})
            </option>
            {batches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.status}) — {batchCounts.get(b.id) ?? 0}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 flex-1 justify-end flex-wrap">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
              }}
              placeholder="Search student name, branch, or login ID…"
              className="w-full text-sm font-medium pl-10 pr-3.5 py-2.5 border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <div className="text-sm text-slate-700 font-bold whitespace-nowrap tabular-nums">
            {searching
              ? 'Searching…'
              : searchQuery.trim()
                ? `Found ${filteredStudents.length} student(s)`
                : `Showing ${filteredStudents.length} loaded student(s)`}
          </div>
          <button
            type="button"
            disabled={loadingStudents || refreshCooldown}
            onClick={() => void handleManualRefresh()}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] rounded-xl text-sm font-extrabold transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${loadingStudents ? 'animate-spin' : ''}`} />
            <span>
              {loadingStudents ? 'Loading…' : refreshCooldown ? 'Updated just now' : 'Refresh'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setIsImportOpen(true)}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-[#1768eb] hover:bg-[#1255c7] text-white rounded-xl text-sm font-extrabold shadow-xs transition-colors whitespace-nowrap"
          >
            <UserPlus className="w-4 h-4" />
            <span>Import Students</span>
          </button>
          {selectedBatch && (
            <button
              type="button"
              onClick={() => {
                setBatchPurgeError(null);
                setBatchPurgeConfirmText('');
                setBatchPurgeTarget(selectedBatch);
              }}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-sm font-extrabold transition-colors whitespace-nowrap"
              title={`Permanently purge batch ${selectedBatch.name} and all ${selectedBatchStudents.length} student(s)`}
            >
              <Trash2 className="w-4 h-4" />
              <span>Purge Batch</span>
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

      {purgeError && !activeVaultStudent && (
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

      {profilesWarning && !loadError && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 px-5 py-3 rounded-2xl text-sm font-semibold flex items-start gap-2.5">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <span>
            Students are listed, but their profile details (branch, contact, TG) could not be read.
            Deploy the latest database security rules, then press Refresh.
          </span>
        </div>
      )}

      {studentsWithUnavailableTg.length > 0 && !loadingStudents && (
        <div className="bg-amber-50 border border-amber-300 text-amber-950 px-5 py-4 rounded-2xl text-sm flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-extrabold">
                {studentsWithUnavailableTg.length} completed student(s) in this view have an unavailable or removed Teacher Guardian.
              </p>
              <p className="text-xs text-amber-800 font-medium mt-0.5">
                {tgs.length > 0
                  ? 'Select an active Teacher Guardian to reassign these students so they can create gate pass requests.'
                  : 'No active Teacher Guardians exist right now. Import or add a Teacher Guardian in the Teacher Guardians tab first.'}
              </p>
              {reassignError && !activeVaultStudent && (
                <p className="text-xs text-rose-700 font-bold mt-1">{reassignError}</p>
              )}
            </div>
          </div>
          {tgs.length > 0 && (
            <div className="flex items-center gap-2 flex-wrap shrink-0">
              <select
                aria-label="Select Teacher Guardian for affected students"
                value={bulkReassignTgUid}
                onChange={(e) => setBulkReassignTgUid(e.target.value)}
                disabled={reassignSubmitting}
                className="text-xs px-3 py-2 border border-amber-300 rounded-xl bg-white font-bold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
              >
                {tgs.map((tg) => (
                  <option key={tg.uid} value={tg.uid}>
                    {tg.fullName}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={reassignSubmitting || !bulkReassignTgUid}
                onClick={() =>
                  void handleReassignStudentTGs(
                    studentsWithUnavailableTg.map((s) => s.uid),
                    bulkReassignTgUid
                  )
                }
                className="px-4 py-2 bg-[#0b235a] hover:bg-[#1768eb] text-white rounded-xl text-xs font-extrabold whitespace-nowrap disabled:opacity-50"
              >
                {reassignSubmitting
                  ? 'Reassigning…'
                  : `Reassign ${studentsWithUnavailableTg.length} Student(s)`}
              </button>
            </div>
          )}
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
            aria-label="Dismiss load error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Students Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {loadingStudents && filteredStudents.length === 0 ? (
          <div className="p-12 text-center space-y-2 text-sm font-semibold text-slate-600">
            <RefreshCw className="w-8 h-8 text-blue-500 mx-auto animate-spin" />
            <p>Loading students…</p>
          </div>
        ) : filteredStudents.length === 0 ? (
          <div className="p-12 text-center space-y-2 text-sm font-medium text-slate-600">
            <GraduationCap className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="font-extrabold text-[#0b235a] text-base">
              {batches.length === 0 && allStudentRecords.length === 0
                ? 'No academic batches exist yet'
                : selectedBatch
                  ? `No students found in batch ${selectedBatch.name}`
                  : 'No students provisioned yet'}
            </p>
            <p>
              {batches.length === 0 ? (
                <>
                  Use <strong>Create Batch</strong> from the left navigation to create an academic batch first.
                </>
              ) : (
                <>
                  Use <strong>Import Students</strong> above to upload an Excel (.xlsx / .csv) roster for this batch.
                </>
              )}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#f4f7fc] text-[#0b235a] text-[13px] font-extrabold uppercase tracking-wide border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3.5">Student Name</th>
                  {!selectedBatch && <th className="px-4 py-3.5">Batch</th>}
                  <th className="px-4 py-3.5">Branch</th>
                  <th className="px-4 py-3.5">Institutional Login ID</th>
                  <th className="px-4 py-3.5">Password Status</th>
                  <th className="px-4 py-3.5">Profile Registration</th>
                  <th className="px-4 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-semibold text-slate-700">
                {filteredStudents.map((student) => (
                  <tr key={student.uid} className="hover:bg-[#f8faff] transition-colors">
                    <td className="px-4 py-3.5 font-extrabold text-[#0b235a]">
                      {student.fullName}
                    </td>
                    {!selectedBatch && (
                      <td className="px-4 py-3.5 text-slate-700 whitespace-nowrap">
                        {student.batchName}
                      </td>
                    )}
                    <td className="px-4 py-3.5 text-slate-700">{student.branch}</td>
                    <td className="px-4 py-3.5 font-mono font-bold text-[#1768eb]">
                      {student.loginId}
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={
                          student.mustChangePassword
                            ? 'text-amber-700 font-extrabold'
                            : 'text-emerald-700 font-extrabold'
                        }
                      >
                        {student.mustChangePassword ? 'Pending' : 'Changed'}
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={
                          student.profileCompleted
                            ? 'text-emerald-700 font-extrabold'
                            : 'text-amber-700 font-extrabold'
                        }
                      >
                        {student.profileStatusLabel}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openVault(student)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0b235a] hover:bg-[#1768eb] text-white rounded-xl text-xs font-extrabold transition-colors whitespace-nowrap"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View Vault</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPurgeError(null);
                            setPurgeConfirmTarget(student);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-2 border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-extrabold transition-colors whitespace-nowrap"
                          title={`Permanently purge ${student.fullName}`}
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

            {hasMoreStudents && (
              <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between text-xs font-bold text-slate-600">
                <span className="tabular-nums">
                  Loaded {loadedUsers.length} student record(s)
                </span>
                <button
                  type="button"
                  disabled={loadingMoreStudents}
                  onClick={() => void handleLoadMoreStudents()}
                  className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] font-extrabold disabled:opacity-50"
                >
                  {loadingMoreStudents ? 'Loading More…' : 'Load More'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Standalone Row Purge Confirmation Modal (when triggered directly from table) */}
      {purgeConfirmTarget && !activeVaultStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-rose-200">
            <div className="bg-rose-700 text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Trash2 className="w-5 h-5" />
                <h3 className="font-extrabold text-lg">Confirm Permanent Student Purge</h3>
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
                This action irreversibly removes this student from the database — including their account record, roster invite, profile &amp; photo record, active pass lock, and all gate pass requests. They will no longer exist inside the application.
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
                  onClick={handleConfirmPurgeStudent}
                  className="px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white rounded-xl font-extrabold disabled:opacity-50"
                >
                  {purgeSubmitting ? 'Purging…' : 'Confirm Permanent Purge'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Student View Vault Modal */}
      {activeVaultStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl border border-slate-200 my-6 flex flex-col">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div>
                <h3 className="font-extrabold text-lg">Student Account Vault</h3>
                <p className="text-xs text-slate-300 font-mono font-bold">
                  {activeVaultStudent.loginId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setActiveVaultStudent(null);
                  setPurgeConfirmTarget(null);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-6 overflow-y-auto max-h-[78vh] text-sm">
              {/* Identity + Photo */}
              <div className="flex flex-col sm:flex-row gap-4 items-start pb-5 border-b border-slate-200">
                <div className="w-20 h-24 rounded-xl border border-slate-300 overflow-hidden bg-slate-100 shrink-0">
                  <StudentPhoto
                    photoVersionId={activeVaultStudent.photoVersionId}
                    legacyPhotoUrl={activeVaultStudent.photoUrl}
                    alt={activeVaultStudent.fullName}
                    className="w-full h-full"
                    imgClassName="w-full h-full object-cover"
                    placeholderLabel="Photo Pending"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2.5 flex-1 w-full">
                  <div>
                    <div className="text-slate-400 font-semibold">Student Name</div>
                    <div className="font-extrabold text-[#0b235a] text-base">
                      {activeVaultStudent.fullName}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400 font-semibold">Institutional Login ID</div>
                    <div className="font-mono font-bold text-blue-700">
                      {activeVaultStudent.loginId}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400 font-semibold">Branch</div>
                    <div className="font-bold text-slate-800">
                      {activeVaultStudent.branch}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400 font-semibold">Batch</div>
                    <div className="font-bold text-slate-800">
                      {activeVaultStudent.batchName}
                    </div>
                  </div>
                </div>
              </div>

              {/* Onboarding & Contact Details ("Pending" for missing fields) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-2.5">
                  <div className="font-extrabold text-[#0b235a]">Account &amp; Onboarding</div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Account Status</span>
                    <span className="font-bold text-slate-900">
                      {activeVaultStudent.accountStatus}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Profile Registration</span>
                    <span
                      className={`font-bold ${
                        activeVaultStudent.profileCompleted
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {activeVaultStudent.profileStatusLabel}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Password Status</span>
                    <span
                      className={`font-bold ${
                        activeVaultStudent.mustChangePassword
                          ? 'text-amber-700'
                          : 'text-emerald-700'
                      }`}
                    >
                      {activeVaultStudent.passwordStatusLabel}
                    </span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-slate-500">Provisioned On</span>
                    <span className="font-mono font-semibold text-slate-700">
                      {formatIST(activeVaultStudent.createdAt)}
                    </span>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <div className="font-extrabold text-[#0b235a]">Guardian &amp; Contact Information</div>
                  <div className="flex justify-between py-1 border-b border-slate-100 gap-2">
                    <span className="text-slate-500">Contact TG</span>
                    <span
                      className={`font-bold text-right ${
                        activeVaultStudent.assignedTgName === 'Pending'
                          ? 'text-amber-700'
                          : activeVaultStudent.profileCompleted &&
                              (!activeVaultStudent.assignedTgUid ||
                                !activeTgIdSet.has(activeVaultStudent.assignedTgUid))
                            ? 'text-rose-700'
                            : 'text-slate-900'
                      }`}
                    >
                      {activeVaultStudent.assignedTgName}
                      {activeVaultStudent.profileCompleted &&
                        (!activeVaultStudent.assignedTgUid ||
                          !activeTgIdSet.has(activeVaultStudent.assignedTgUid)) &&
                        ' (Unavailable / Removed)'}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Parent Contact Number</span>
                    <span
                      className={`font-mono font-bold ${
                        activeVaultStudent.parentContact === 'Pending'
                          ? 'text-amber-700'
                          : 'text-slate-900'
                      }`}
                    >
                      {activeVaultStudent.parentContact}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100">
                    <span className="text-slate-500">Student Contact Number</span>
                    <span
                      className={`font-mono font-bold ${
                        activeVaultStudent.contactNumber === 'Pending'
                          ? 'text-amber-700'
                          : 'text-slate-900'
                      }`}
                    >
                      {activeVaultStudent.contactNumber}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-slate-100 gap-2">
                    <span className="text-slate-500 shrink-0">Recovery Email</span>
                    <span
                      className={`font-mono text-right ${
                        activeVaultStudent.recoveryEmailVerified
                          ? 'text-emerald-700 font-bold'
                          : 'text-amber-700 font-sans font-bold'
                      }`}
                    >
                      {activeVaultStudent.recoveryEmailVerified
                        ? `Verified (${activeVaultStudent.recoveryEmailMasked})`
                        : 'Pending'}
                    </span>
                  </div>
                  <div className="flex justify-between py-1 gap-2">
                    <span className="text-slate-500 shrink-0">Credential Delivery</span>
                    <span className="text-slate-700 text-right font-medium">
                      {activeVaultStudent.credentialDeliveryStatus}
                    </span>
                  </div>
                </div>
              </div>

              {/* Reassign Teacher Guardian (HOD Administration) */}
              {activeVaultStudent.profileCompleted && (
                <div className="pt-4 border-t border-slate-200 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="font-extrabold text-[#0b235a] text-sm">
                        Assign / Reassign Teacher Guardian
                      </div>
                      <p className="text-xs text-slate-600 font-medium">
                        Update this student&apos;s assigned active Teacher Guardian for future gate pass requests.
                      </p>
                    </div>
                    {tgs.length > 0 ? (
                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        <select
                          aria-label="Reassign Teacher Guardian"
                          value={vaultReassignTgUid}
                          onChange={(e) => setVaultReassignTgUid(e.target.value)}
                          disabled={reassignSubmitting}
                          className="text-xs px-3 py-2 border border-slate-300 rounded-xl bg-white font-bold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          {tgs.map((tg) => (
                            <option key={tg.uid} value={tg.uid}>
                              {tg.fullName}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={
                            reassignSubmitting ||
                            !vaultReassignTgUid ||
                            vaultReassignTgUid === activeVaultStudent.assignedTgUid
                          }
                          onClick={() =>
                            void handleReassignStudentTGs(
                              [activeVaultStudent.uid],
                              vaultReassignTgUid
                            )
                          }
                          className="px-3.5 py-2 bg-[#0b235a] hover:bg-[#1768eb] text-white rounded-xl text-xs font-extrabold whitespace-nowrap disabled:opacity-50"
                        >
                          {reassignSubmitting ? 'Updating…' : 'Update TG'}
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs font-bold text-amber-700">
                        No active Teacher Guardians available
                      </span>
                    )}
                  </div>
                  {reassignError && (
                    <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-semibold flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <span>{reassignError}</span>
                    </div>
                  )}
                </div>
              )}

              {/* Permanent Student Purge (HOD Administration) */}
              <div className="pt-4 border-t border-slate-200 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="font-extrabold text-rose-800 text-base">
                      Permanently Purge Student
                    </div>
                    <p className="text-slate-600 font-medium">
                      Permanently deletes this student&apos;s user record, invite, profile, active lock, and all gate pass requests from the database so they no longer exist in the application.
                    </p>
                  </div>
                  {!purgeConfirmTarget && (
                    <button
                      type="button"
                      onClick={() => {
                        setPurgeConfirmTarget(activeVaultStudent);
                        setPurgeError(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 border border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100 rounded-xl font-extrabold whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Purge Student</span>
                    </button>
                  )}
                </div>

                {purgeError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl flex items-start gap-2 font-semibold">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>{purgeError}</span>
                  </div>
                )}

                {purgeConfirmTarget && purgeConfirmTarget.uid === activeVaultStudent.uid && (
                  <div className="p-4 bg-rose-50 border border-rose-300 rounded-xl space-y-3">
                    <div className="font-extrabold text-rose-900">
                      Confirm Permanent Purge of {purgeConfirmTarget.fullName} ({purgeConfirmTarget.loginId})
                    </div>
                    <p className="text-rose-800 font-medium">
                      This will permanently delete all portal profile, enrollment, and gate pass records for this student and remove their institutional sign-in access. This cannot be undone.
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
                        onClick={handleConfirmPurgeStudent}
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
      {/* Whole-Batch Permanent Purge Confirmation Modal */}
      {batchPurgeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-rose-200">
            <div className="bg-rose-700 text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Trash2 className="w-5 h-5" />
                <h3 className="font-extrabold text-lg">Confirm Permanent Batch Purge</h3>
              </div>
              <button
                type="button"
                disabled={batchPurgeSubmitting}
                onClick={() => setBatchPurgeTarget(null)}
                className="p-1.5 rounded-lg text-rose-100 hover:text-white hover:bg-rose-800 disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-sm">
              <p className="font-bold text-slate-900 text-base">
                Permanently purge entire batch{' '}
                <span className="text-rose-700">{batchPurgeTarget.name}</span>?
              </p>

              <div className="grid grid-cols-2 gap-3 bg-rose-50/70 border border-rose-200 rounded-xl p-3.5 text-xs">
                <div>
                  <span className="text-rose-700 font-bold block">Students to Remove</span>
                  <span className="text-xl font-black text-rose-900 tabular-nums">
                    {batchPurgeImpact.studentsCount}
                  </span>
                </div>
                <div>
                  <span className="text-rose-700 font-bold block">Gate Passes to Remove</span>
                  <span className="text-xl font-black text-rose-900 tabular-nums">
                    {batchPurgeImpact.requestsCount}
                  </span>
                </div>
              </div>

              <p className="text-slate-600 font-medium leading-relaxed">
                This irreversibly deletes the academic batch along with every student belonging to it
                — including their sign-in credentials, passwords, roster invites, profiles, photos,
                active locks, notification devices, and all gate pass records from every HOD and TG
                dashboard and history view.
              </p>

              <div className="space-y-1.5">
                <label
                  htmlFor="students-view-batch-purge-confirm"
                  className="block text-xs font-extrabold text-slate-800"
                >
                  Type{' '}
                  <span className="font-mono bg-slate-100 px-1.5 py-0.5 rounded border border-slate-300 text-rose-700">
                    {batchPurgeTarget.name}
                  </span>{' '}
                  to confirm:
                </label>
                <input
                  id="students-view-batch-purge-confirm"
                  type="text"
                  value={batchPurgeConfirmText}
                  disabled={batchPurgeSubmitting}
                  onChange={(e) => setBatchPurgeConfirmText(e.target.value)}
                  placeholder={batchPurgeTarget.name}
                  className="w-full px-3.5 py-2.5 border border-rose-300 rounded-xl bg-white text-slate-900 font-bold outline-none focus:ring-2 focus:ring-rose-500"
                />
              </div>

              {batchPurgeError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl flex items-start gap-2 font-semibold">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{batchPurgeError}</span>
                </div>
              )}

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={batchPurgeSubmitting}
                  onClick={() => {
                    setBatchPurgeTarget(null);
                    setBatchPurgeConfirmText('');
                    setBatchPurgeError(null);
                  }}
                  className="px-4 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-xl font-bold"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    batchPurgeSubmitting ||
                    batchPurgeConfirmText.trim() !== batchPurgeTarget.name.trim()
                  }
                  onClick={handleConfirmPurgeBatch}
                  className="px-4 py-2 bg-rose-700 hover:bg-rose-800 text-white rounded-xl font-extrabold disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {batchPurgeSubmitting
                    ? 'Purging Batch & Students…'
                    : 'Confirm Permanent Batch Purge'}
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
        lockedRole="STUDENT"
        initialBatchId={effectiveBatchId === 'ALL' ? (batches[0]?.id || '') : effectiveBatchId}
        onImportComplete={() => {
          void Promise.all([loadStudents(true), loadBatchCounts(true), onDataMutated?.(['counts'])]);
        }}
      />
    </div>
  );
};
