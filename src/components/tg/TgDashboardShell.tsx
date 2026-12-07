import React, { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Users,
  History,
  Menu,
  X,
  LogOut,
  Calendar,
  AlertTriangle,
  CheckCircle2,
  Search,
  Eye,
  Lock,
  User,
  RotateCcw,
  Filter,
  ShieldCheck,
} from 'lucide-react';
import {
  GatePassRequest,
  StudentProfile,
  UserAccount,
} from '../../types';
import { formatIST } from '../../utils/date';
import {
  buildStudentVaultRecordForTG,
  StudentVaultRecord,
} from '../../utils/vaultHelpers';
import {
  TgHistoryFilters,
  TgHistoryStatusFilter,
  filterTgHistoryRequests,
  getTgRequestDisplayStatus,
} from '../../utils/historyFilters';
import { firestoreCacheService, type StreamSyncMetadata } from '../../services/cache';
import { SyncStatusBadge } from '../common/SyncStatusBadge';
import { LiveClock } from '../common/LiveClock';
import { StudentPhoto } from '../common/StudentPhoto';

export type TgSection = 'PENDING' | 'STUDENTS' | 'HISTORY';

interface TgDashboardShellProps {
  currentUser: UserAccount;
  currentTime?: string;
  syncMeta?: StreamSyncMetadata;
  actionError: string | null;
  onDismissActionError: () => void;
  onLogout: () => void;
  tgSection: TgSection;
  onChangeTgSection: (section: TgSection) => void;
  tgPendingRequests: GatePassRequest[];
  tgAllRequests: GatePassRequest[];
  tgStudents: StudentProfile[];
  tgStudentCount?: number;
  busyId: string | null;
  highlightedRequestId: string | null;
  onTgApprove: (req: GatePassRequest) => void;
  onTgReject?: (req: GatePassRequest) => Promise<void> | void;
  hasMoreHistory?: boolean;
  loadingMoreHistory?: boolean;
  onLoadMoreHistory?: () => void;
  notificationBell?: React.ReactNode;
  notificationBanner?: React.ReactNode;
  pendingAlertControl?: React.ReactNode;
}

const DEFAULT_TG_HISTORY_FILTERS: TgHistoryFilters = {
  branch: 'ALL',
  dateFrom: '',
  dateTo: '',
  status: 'ALL',
};

const TONE_CLASSES: Record<string, string> = {
  amber: 'text-amber-800 bg-amber-50 border-amber-200',
  sky: 'text-blue-800 bg-blue-50 border-blue-200',
  emerald: 'text-emerald-800 bg-emerald-50 border-emerald-200',
  slate: 'text-slate-700 bg-slate-100 border-slate-200',
  rose: 'text-rose-800 bg-rose-50 border-rose-200',
};

export const TgDashboardShell: React.FC<TgDashboardShellProps> = ({
  currentUser,
  currentTime: _currentTime,
  syncMeta,
  actionError,
  onDismissActionError,
  onLogout,
  tgSection,
  onChangeTgSection,
  tgPendingRequests,
  tgAllRequests,
  tgStudents,
  tgStudentCount = 0,
  busyId,
  highlightedRequestId,
  onTgApprove,
  onTgReject,
  hasMoreHistory = false,
  loadingMoreHistory = false,
  onLoadMoreHistory,
  notificationBell,
  notificationBanner,
  pendingAlertControl,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [desktopSidebarCollapsed, setDesktopSidebarCollapsed] = useState(false);

  // View Students state
  const [studentSearch, setStudentSearch] = useState('');
  const [activeVaultStudent, setActiveVaultStudent] = useState<StudentVaultRecord | null>(
    null
  );

  // Gate Pass History filters & pass inspection state
  const [historyFilters, setHistoryFilters] = useState<TgHistoryFilters>(
    DEFAULT_TG_HISTORY_FILTERS
  );
  const [inspectPassTarget, setInspectPassTarget] = useState<GatePassRequest | null>(
    null
  );
  const [rejectConfirmTarget, setRejectConfirmTarget] = useState<GatePassRequest | null>(
    null
  );

  useEffect(() => {
    let active = true;
    void firestoreCacheService
      .getUiPref<TgHistoryFilters>(
        currentUser.uid,
        'tgHistoryFilters',
        DEFAULT_TG_HISTORY_FILTERS
      )
      .then((saved) => {
        if (active && saved) setHistoryFilters({ ...DEFAULT_TG_HISTORY_FILTERS, ...saved });
      });
    return () => {
      active = false;
    };
  }, [currentUser.uid]);

  useEffect(() => {
    void firestoreCacheService.setUiPref(currentUser.uid, 'tgHistoryFilters', historyFilters);
  }, [currentUser.uid, historyFilters]);

  const handleToggleSidebar = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setMobileMenuOpen((prev) => !prev);
    } else {
      setDesktopSidebarCollapsed((prev) => !prev);
    }
  };

  const handleNavClick = (section: TgSection) => {
    onChangeTgSection(section);
    setMobileMenuOpen(false);
  };

  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    const sorted = [...tgStudents].sort((a, b) => a.fullName.localeCompare(b.fullName));
    if (!q) return sorted;
    return sorted.filter(
      (s) =>
        s.fullName.toLowerCase().includes(q) ||
        s.loginId.toLowerCase().includes(q) ||
        s.branch.toLowerCase().includes(q) ||
        s.batchName.toLowerCase().includes(q)
    );
  }, [tgStudents, studentSearch]);

  const tgBranchOptions = useMemo(() => {
    const set = new Set<string>();
    tgAllRequests.forEach((r) => {
      if (r.branch?.trim()) set.add(r.branch.trim());
    });
    tgStudents.forEach((s) => {
      if (s.branch?.trim()) set.add(s.branch.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [tgAllRequests, tgStudents]);

  const filteredHistoryRequests = useMemo(() => {
    return filterTgHistoryRequests(tgAllRequests, historyFilters);
  }, [tgAllRequests, historyFilters]);

  const hasHistoryFilters =
    historyFilters.branch !== 'ALL' ||
    historyFilters.dateFrom !== '' ||
    historyFilters.dateTo !== '' ||
    historyFilters.status !== 'ALL';

  const assignedStudentCount = tgStudents.length > 0 ? tgStudents.length : tgStudentCount;

  const sectionSubtitle =
    tgSection === 'PENDING'
      ? 'Teacher Guardian — Pending Gate Pass Authorizations'
      : tgSection === 'STUDENTS'
      ? 'Teacher Guardian — Assigned Student Information Vaults'
      : 'Teacher Guardian — Scoped Gate Pass History';

  const renderSidebarContent = (isMobile = false) => (
    <div className="flex flex-col h-full bg-gradient-to-b from-[#07266b] via-[#061f59] to-[#031339] text-white select-none">
      {/* Brand Crest */}
      <div className="px-5 pt-6 pb-5 flex flex-col items-center text-center border-b border-white/10 relative">
        {isMobile && (
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation menu"
            className="absolute right-3 top-3 p-1.5 rounded-lg text-blue-100/80 hover:text-white hover:bg-white/10"
          >
            <X className="w-5 h-5" />
          </button>
        )}

        <div className="bg-white rounded-2xl p-2 shadow-lg shadow-blue-950/50 inline-flex items-center justify-center">
          <img
            src="/assets/aistudio/image_c7f78129.png"
            alt="SISTec Emblem"
            referrerPolicy="no-referrer"
            className="h-20 w-auto object-contain"
          />
        </div>

        <h1 className="mt-3 text-2xl font-black tracking-tight text-white">SISTec</h1>
        <p className="mt-1 text-[13px] font-semibold text-blue-100 leading-snug max-w-[195px]">
          Digital Gate Pass Management System
        </p>
      </div>

      {/* Navigation */}
      <nav className="flex-1 px-3.5 py-5 space-y-2 overflow-y-auto">
        <button
          type="button"
          onClick={() => handleNavClick('PENDING')}
          className={`w-full flex items-center justify-between px-4 py-3 rounded-xl text-[15px] font-bold transition-all ${
            tgSection === 'PENDING'
              ? 'bg-gradient-to-r from-[#1768eb] to-[#2980ff] text-white shadow-md shadow-blue-950/40 font-extrabold'
              : 'text-blue-100 hover:bg-white/10 hover:text-white'
          }`}
        >
          <span className="flex items-center gap-3">
            <Clock className="w-[18px] h-[18px] shrink-0" />
            <span>Pending Requests</span>
          </span>
          {tgPendingRequests.length > 0 && (
            <span className="text-xs font-extrabold px-2 py-0.5 rounded-md bg-rose-500 text-white tabular-nums">
              {tgPendingRequests.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => handleNavClick('STUDENTS')}
          className={`w-full flex items-center justify-between px-4 py-3 rounded-xl text-[15px] font-bold transition-all ${
            tgSection === 'STUDENTS'
              ? 'bg-gradient-to-r from-[#1768eb] to-[#2980ff] text-white shadow-md shadow-blue-950/40 font-extrabold'
              : 'text-blue-100 hover:bg-white/10 hover:text-white'
          }`}
        >
          <span className="flex items-center gap-3">
            <Users className="w-[18px] h-[18px] shrink-0" />
            <span>View Students</span>
          </span>
          <span className="text-xs font-extrabold text-blue-100/90 tabular-nums">
            {assignedStudentCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() => handleNavClick('HISTORY')}
          className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl text-[15px] font-bold transition-all ${
            tgSection === 'HISTORY'
              ? 'bg-gradient-to-r from-[#1768eb] to-[#2980ff] text-white shadow-md shadow-blue-950/40 font-extrabold'
              : 'text-blue-100 hover:bg-white/10 hover:text-white'
          }`}
        >
          <History className="w-[18px] h-[18px] shrink-0" />
          <span>Gate Pass History</span>
        </button>
      </nav>

      {/* Bottom Profile Card + Logout */}
      <div className="p-3.5 border-t border-white/10 space-y-2.5">
        <div className="bg-white/[0.1] border border-white/15 rounded-2xl p-3.5 space-y-2">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-white text-[#1768eb] flex items-center justify-center shrink-0 shadow-sm">
              <User className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <span className="text-[15px] font-extrabold text-white block truncate">
                {currentUser.displayName}
              </span>
              <span className="text-xs text-blue-100/90 font-bold block">
                Teacher Guardian
              </span>
              <span className="text-[11px] font-mono text-yellow-300 block truncate">
                {currentUser.loginId}
              </span>
            </div>
          </div>
          <div className="pt-1.5 border-t border-white/10 flex items-center justify-between text-[11px] font-bold text-emerald-300">
            <span className="inline-flex items-center gap-1">
              <Lock className="w-3 h-3" />
              <span>Profile Locked</span>
            </span>
            <span className="text-blue-100/80">
              {currentUser.recoveryEmailVerified ? 'Email Verified' : 'Active'}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={onLogout}
          className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border border-white/30 hover:bg-white/10 text-white text-sm font-bold transition-colors"
        >
          <LogOut className="w-4 h-4" />
          <span>Logout</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#f4f7fc] flex font-['Plus_Jakarta_Sans','Inter',sans-serif] selection:bg-blue-600 selection:text-white">
      {/* Desktop Sticky Left Navy Sidebar */}
      {!desktopSidebarCollapsed && (
        <aside className="hidden lg:block w-[264px] shrink-0 sticky top-0 h-screen z-30 shadow-xl shadow-slate-900/10 no-print">
          {renderSidebarContent(false)}
        </aside>
      )}

      {/* Mobile Slide-over Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex no-print">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-[272px] max-w-[84vw] h-full shadow-2xl z-10">
            {renderSidebarContent(true)}
          </aside>
        </div>
      )}

      {/* Right Main Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top White Header Bar */}
        <header className="bg-white border-b border-slate-200/80 px-4 sm:px-6 lg:px-8 py-4 flex items-center justify-between gap-4 sticky top-0 z-20 no-print">
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              onClick={handleToggleSidebar}
              aria-label="Toggle navigation sidebar"
              className="w-10 h-10 rounded-full border border-slate-300 bg-white hover:bg-slate-50 text-[#0b276b] flex items-center justify-center transition-colors shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h2 className="text-xl sm:text-[26px] font-black text-[#0b235a] tracking-tight leading-tight truncate">
                TG Dashboard
              </h2>
              <p className="text-[13px] sm:text-sm text-slate-600 font-semibold truncate">
                {sectionSubtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <SyncStatusBadge meta={syncMeta} variant="light" />
            <div className="hidden sm:inline-flex items-center gap-2 px-4 py-2 rounded-full border border-slate-300 bg-slate-50/80 text-[13px] sm:text-sm font-bold text-slate-800 tabular-nums">
              <Calendar className="w-4 h-4 text-[#1768eb]" />
              <LiveClock />
            </div>

            {notificationBell}

            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-extrabold text-[#0b235a] hover:bg-slate-100 transition-colors whitespace-nowrap"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign out</span>
            </button>
          </div>
        </header>

        {/* Scrollable Content Viewport */}
        <main className="flex-1 p-4 sm:p-6 lg:p-7 space-y-6 max-w-[1440px] w-full mx-auto">
          {notificationBanner}
          {pendingAlertControl}

          {actionError && (
            <div className="p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl text-sm font-semibold flex items-center justify-between gap-2 no-print">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
                <span>{actionError}</span>
              </div>
              <button
                type="button"
                onClick={onDismissActionError}
                className="text-rose-500 hover:text-rose-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          )}

          {/* SECTION 1: PENDING REQUESTS */}
          {tgSection === 'PENDING' && (
            <div className="space-y-5">
              {/* Summary Strip */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between">
                  <div>
                    <span className="text-xs font-extrabold uppercase tracking-wide text-slate-500 block">
                      Awaiting Your Review
                    </span>
                    <span className="text-3xl font-black text-[#0b235a] tabular-nums mt-1 block">
                      {tgPendingRequests.length}
                    </span>
                  </div>
                  <Clock className="w-8 h-8 text-[#1768eb]" />
                </div>
                <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between">
                  <div>
                    <span className="text-xs font-extrabold uppercase tracking-wide text-slate-500 block">
                      Assigned Students
                    </span>
                    <span className="text-3xl font-black text-[#0b235a] tabular-nums mt-1 block">
                      {assignedStudentCount}
                    </span>
                  </div>
                  <Users className="w-8 h-8 text-indigo-600" />
                </div>
                <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-xs flex items-center justify-between">
                  <div>
                    <span className="text-xs font-extrabold uppercase tracking-wide text-slate-500 block">
                      Total Tracked Requests
                    </span>
                    <span className="text-3xl font-black text-[#0b235a] tabular-nums mt-1 block">
                      {tgAllRequests.length}
                    </span>
                  </div>
                  <History className="w-8 h-8 text-emerald-600" />
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
                  <div>
                    <h3 className="text-lg font-black text-[#0b235a]">
                      Pending Requests Queue
                    </h3>
                    <p className="text-xs sm:text-sm font-medium text-slate-600">
                      Review assigned student requests and forward verified requests to the HOD.
                    </p>
                  </div>
                  <span className="text-xs font-extrabold text-slate-700 tabular-nums">
                    {tgPendingRequests.length} pending
                  </span>
                </div>

                {tgPendingRequests.length === 0 ? (
                  <div className="p-12 text-center space-y-2">
                    <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                    <p className="text-base font-black text-[#0b235a]">
                      All Pending Requests Resolved
                    </p>
                    <p className="text-sm font-medium text-slate-500">
                      New submissions from students assigned to you will appear here in real time.
                    </p>
                  </div>
                ) : (
                  <div className="p-5 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {tgPendingRequests.map((req) => (
                      <div
                        key={req.id}
                        className={`bg-[#f8faff] rounded-2xl p-5 border flex flex-col justify-between space-y-4 transition-all ${
                          highlightedRequestId === req.id
                            ? 'border-[#1768eb] ring-2 ring-[#1768eb]/25'
                            : 'border-blue-200 hover:border-blue-400'
                        }`}
                      >
                        <div className="space-y-3">
                          <div className="flex items-start gap-3.5">
                            <div className="w-16 h-20 bg-white rounded-xl border border-slate-300 overflow-hidden shrink-0">
                              <StudentPhoto
                                photoVersionId={req.photoVersionId}
                                legacyPhotoUrl={req.photoUrl}
                                alt={req.studentName}
                                className="w-full h-full"
                                imgClassName="w-full h-full object-cover"
                              />
                            </div>
                            <div className="space-y-1 min-w-0">
                              <span className="font-mono text-xs text-[#1768eb] font-extrabold block tabular-nums">
                                {req.gatePassNo}
                              </span>
                              <h4 className="font-black text-[#0b235a] text-base leading-tight truncate">
                                {req.studentName}
                              </h4>
                              <p className="text-xs font-semibold text-slate-700 truncate">
                                {req.branch} • {req.academicBatch}
                              </p>
                              <p className="text-xs text-slate-600 font-mono">
                                Parent: {req.parentContact}
                              </p>
                            </div>
                          </div>

                          <div className="p-3 bg-white border border-slate-200 rounded-xl space-y-1.5 text-xs">
                            <div>
                              <span className="text-[11px] uppercase font-extrabold text-slate-400 block">
                                Reason for Leaving
                              </span>
                              <span className="font-bold text-slate-900">{req.reason}</span>
                            </div>
                            <div className="pt-1 border-t border-slate-100 text-[11px] font-mono text-slate-500 tabular-nums">
                              Submitted: {formatIST(req.createdAt)}
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <button
                            type="button"
                            onClick={() => setInspectPassTarget(req)}
                            className="py-2.5 px-2.5 border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] rounded-xl text-xs font-extrabold transition-colors"
                          >
                            Inspect
                          </button>
                          <button
                            type="button"
                            disabled={busyId === req.id}
                            onClick={() => setRejectConfirmTarget(req)}
                            className="py-2.5 px-2.5 border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-extrabold transition-colors disabled:opacity-50"
                          >
                            Reject
                          </button>
                          <button
                            type="button"
                            disabled={busyId === req.id}
                            onClick={() => onTgApprove(req)}
                            className="py-2.5 px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-extrabold shadow-xs transition-all disabled:opacity-50"
                          >
                            {busyId === req.id ? 'Processing…' : 'Approve to HOD'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SECTION 2: VIEW STUDENTS (SCOPED READ-ONLY VAULT) */}
          {tgSection === 'STUDENTS' && (
            <div className="space-y-5">
              <div className="bg-white rounded-2xl border border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-lg sm:text-xl font-black text-[#0b235a]">
                    Assigned Students
                  </h3>
                  <p className="text-xs sm:text-sm font-medium text-slate-600">
                    Students currently assigned to you ({tgStudents.length}). Click View Vault to inspect verified student records.
                  </p>
                </div>

                <div className="relative flex-1 max-w-sm">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                  <input
                    type="text"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder="Search student name, ID, branch, batch…"
                    className="w-full text-sm font-medium pl-10 pr-3.5 py-2.5 border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-[#1768eb]"
                  />
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
                {filteredStudents.length === 0 ? (
                  <div className="p-12 text-center space-y-2">
                    <Users className="w-10 h-10 text-slate-300 mx-auto" />
                    <p className="text-base font-black text-[#0b235a]">
                      {tgStudents.length === 0
                        ? 'No Students Assigned Yet'
                        : 'No Matching Students Found'}
                    </p>
                    <p className="text-sm font-medium text-slate-500">
                      {tgStudents.length === 0
                        ? 'Students who select you as their Teacher Guardian during registration will appear here automatically.'
                        : 'Try clearing or modifying your search query.'}
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-[#f4f7fc] text-[#0b235a] text-[12px] font-extrabold uppercase tracking-wide border-b border-slate-200">
                        <tr>
                          <th className="px-5 py-3.5">Student Name</th>
                          <th className="px-5 py-3.5">Institutional ID</th>
                          <th className="px-5 py-3.5">Branch</th>
                          <th className="px-5 py-3.5">Academic Batch</th>
                          <th className="px-5 py-3.5">Student / Parent Contact</th>
                          <th className="px-5 py-3.5 text-right">Information Vault</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-[13px] font-semibold text-slate-700">
                        {filteredStudents.map((student) => (
                          <tr
                            key={student.uid}
                            className="hover:bg-[#f8faff] transition-colors"
                          >
                            <td className="px-5 py-3.5">
                              <div className="flex items-center gap-3">
                                <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-200 text-[#0b235a] flex items-center justify-center font-black text-xs shrink-0">
                                  {student.fullName
                                    .split(/\s+/)
                                    .filter(Boolean)
                                    .slice(0, 2)
                                    .map((part) => part[0]?.toUpperCase() || '')
                                    .join('') || 'ST'}
                                </div>
                                <span className="font-extrabold text-[#0b235a]">
                                  {student.fullName}
                                </span>
                              </div>
                            </td>
                            <td className="px-5 py-3.5 font-mono text-xs text-[#1768eb] font-bold">
                              {student.loginId}
                            </td>
                            <td className="px-5 py-3.5 text-slate-800">{student.branch}</td>
                            <td className="px-5 py-3.5 font-mono text-xs text-slate-600">
                              {student.batchName}
                            </td>
                            <td className="px-5 py-3.5 font-mono text-xs text-slate-600 tabular-nums">
                              <div>Stu: {student.contactNumber}</div>
                              <div>Par: {student.parentContact}</div>
                            </td>
                            <td className="px-5 py-3.5 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() =>
                                  setActiveVaultStudent(
                                    buildStudentVaultRecordForTG(student)
                                  )
                                }
                                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] text-xs font-extrabold transition-colors"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>View Vault</span>
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SECTION 3: GATE PASS HISTORY (TG-SCOPED WITH COMBINED FILTERS) */}
          {tgSection === 'HISTORY' && (
            <div className="space-y-5">
              <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-[#ebf3ff] text-[#1768eb] flex items-center justify-center shrink-0">
                      <History className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-lg sm:text-xl font-black text-[#0b235a]">
                        Gate Pass History
                      </h3>
                      <p className="text-xs sm:text-sm font-medium text-slate-600">
                        All gate pass requests assigned to you across every stage (Pending, Approved, and HOD Approved).
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-xs sm:text-sm font-bold text-slate-700 tabular-nums">
                      Showing {filteredHistoryRequests.length} of {tgAllRequests.length} record(s)
                    </span>
                    {hasHistoryFilters && (
                      <button
                        type="button"
                        onClick={() => setHistoryFilters(DEFAULT_TG_HISTORY_FILTERS)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-extrabold text-[#0b235a] transition-colors"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Clear All</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Combined Filter Controls (Branch, Date From IST, Date To IST, Status) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div className="space-y-1">
                    <label
                      htmlFor="tg-history-branch"
                      className="block font-extrabold text-slate-700"
                    >
                      Branch
                    </label>
                    <select
                      id="tg-history-branch"
                      value={historyFilters.branch}
                      onChange={(e) =>
                        setHistoryFilters((prev) => ({
                          ...prev,
                          branch: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-slate-800 font-medium outline-none focus:ring-2 focus:ring-[#1768eb]"
                    >
                      <option value="ALL">All Branches</option>
                      {tgBranchOptions.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="tg-history-from"
                      className="block font-extrabold text-slate-700 flex items-center gap-1"
                    >
                      <Calendar className="w-3 h-3 text-slate-500" />
                      <span>Date From (IST)</span>
                    </label>
                    <input
                      id="tg-history-from"
                      type="date"
                      value={historyFilters.dateFrom}
                      onChange={(e) =>
                        setHistoryFilters((prev) => ({
                          ...prev,
                          dateFrom: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-slate-800 font-medium tabular-nums outline-none focus:ring-2 focus:ring-[#1768eb]"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="tg-history-to"
                      className="block font-extrabold text-slate-700 flex items-center gap-1"
                    >
                      <Calendar className="w-3 h-3 text-slate-500" />
                      <span>Date To (IST)</span>
                    </label>
                    <input
                      id="tg-history-to"
                      type="date"
                      value={historyFilters.dateTo}
                      onChange={(e) =>
                        setHistoryFilters((prev) => ({
                          ...prev,
                          dateTo: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-slate-800 font-medium tabular-nums outline-none focus:ring-2 focus:ring-[#1768eb]"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor="tg-history-status"
                      className="block font-extrabold text-slate-700 flex items-center gap-1"
                    >
                      <Filter className="w-3 h-3 text-slate-500" />
                      <span>Status</span>
                    </label>
                    <select
                      id="tg-history-status"
                      value={historyFilters.status}
                      onChange={(e) =>
                        setHistoryFilters((prev) => ({
                          ...prev,
                          status: e.target.value as TgHistoryStatusFilter,
                        }))
                      }
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-slate-800 font-medium outline-none focus:ring-2 focus:ring-[#1768eb]"
                    >
                      <option value="ALL">All Statuses</option>
                      <option value="PENDING">Pending (Awaiting TG)</option>
                      <option value="APPROVED">Approved (Awaiting HOD)</option>
                      <option value="HOD_APPROVED">HOD Approved</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
                {filteredHistoryRequests.length === 0 ? (
                  <div className="p-12 text-center space-y-3">
                    <History className="w-10 h-10 text-slate-300 mx-auto" />
                    <div className="space-y-1">
                      <p className="text-base font-black text-[#0b235a]">
                        {tgAllRequests.length === 0
                          ? 'No Gate Pass History Recorded Yet'
                          : 'No History Records Match Selected Filters'}
                      </p>
                      <p className="text-sm font-medium text-slate-500">
                        {tgAllRequests.length === 0
                          ? 'Gate pass requests submitted by your assigned students will appear here.'
                          : 'Adjust branch, IST dates, or status filters to see matching records.'}
                      </p>
                    </div>
                    {hasHistoryFilters && (
                      <button
                        type="button"
                        onClick={() => setHistoryFilters(DEFAULT_TG_HISTORY_FILTERS)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1768eb] hover:bg-[#1255c7] text-white text-xs font-extrabold"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Clear All Filters</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-[#f4f7fc] text-[#0b235a] text-[12px] font-extrabold uppercase tracking-wide border-b border-slate-200">
                        <tr>
                          <th className="px-4 py-3.5">Pass #</th>
                          <th className="px-4 py-3.5">Student Name</th>
                          <th className="px-4 py-3.5">Branch / Batch</th>
                          <th className="px-4 py-3.5">Reason</th>
                          <th className="px-4 py-3.5">Requested On (IST)</th>
                          <th className="px-4 py-3.5">Status</th>
                          <th className="px-4 py-3.5 text-right">Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-[13px] font-semibold text-slate-700">
                        {filteredHistoryRequests.map((req) => {
                          const meta = getTgRequestDisplayStatus(req);
                          return (
                            <tr
                              key={req.id}
                              className="hover:bg-[#f8faff] transition-colors"
                            >
                              <td className="px-4 py-3.5 font-mono font-extrabold text-[#1768eb] whitespace-nowrap tabular-nums">
                                {req.gatePassNo}
                              </td>
                              <td className="px-4 py-3.5">
                                <div className="font-extrabold text-[#0b235a]">
                                  {req.studentName}
                                </div>
                                <div className="text-xs font-mono text-slate-500">
                                  {req.studentLoginId}
                                </div>
                              </td>
                              <td className="px-4 py-3.5">
                                <div className="text-slate-800">{req.branch}</div>
                                <div className="text-xs font-mono text-slate-500">
                                  {req.academicBatch}
                                </div>
                              </td>
                              <td className="px-4 py-3.5 text-slate-700 max-w-xs truncate">
                                {req.reason}
                              </td>
                              <td className="px-4 py-3.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                                {formatIST(req.createdAt)}
                              </td>
                              <td className="px-4 py-3.5 whitespace-nowrap">
                                <span
                                  className={`inline-block px-2.5 py-1 rounded-md border text-xs font-extrabold ${
                                    TONE_CLASSES[meta.tone] || TONE_CLASSES.slate
                                  }`}
                                >
                                  {meta.label}
                                </span>
                                <span className="block text-[11px] text-slate-500 mt-0.5">
                                  {meta.detail}
                                </span>
                                {req.hodOverride === true && (
                                  <span className="mt-1 block w-fit px-2 py-0.5 rounded-md border border-amber-300 bg-amber-50 text-amber-900 text-[11px] font-extrabold">
                                    HOD override (TG absent)
                                  </span>
                                )}
                              </td>
                              <td className="px-4 py-3.5 text-right whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => setInspectPassTarget(req)}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] text-xs font-extrabold transition-colors"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>Open Pass</span>
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {hasMoreHistory && onLoadMoreHistory && (
                  <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between text-xs font-bold text-slate-600">
                    <span className="tabular-nums">
                      Loaded {tgAllRequests.length} most recent assigned requests
                    </span>
                    <button
                      type="button"
                      disabled={loadingMoreHistory}
                      onClick={onLoadMoreHistory}
                      className="px-3.5 py-1.5 rounded-lg border border-blue-300 bg-blue-50 hover:bg-blue-100 text-[#0b235a] font-extrabold disabled:opacity-50"
                    >
                      {loadingMoreHistory ? 'Loading Archive…' : 'Load Older Records'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* READ-ONLY STUDENT INFORMATION VAULT MODAL (NO EDIT / NO PURGE) */}
      {activeVaultStudent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 overflow-y-auto no-print">
          <div className="bg-white rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl border border-slate-200 my-6">
            <div className="bg-[#082468] text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-5 h-5 text-yellow-400" />
                <div>
                  <h3 className="font-bold text-base">Student Information Vault</h3>
                  <p className="text-xs text-blue-100 font-mono">
                    {activeVaultStudent.loginId}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveVaultStudent(null)}
                className="p-1.5 rounded-lg text-blue-100 hover:text-white hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-5 text-xs sm:text-sm max-h-[82vh] overflow-y-auto">
              <div className="flex items-start gap-4">
                <div className="w-24 h-28 bg-slate-100 rounded-xl border border-slate-300 overflow-hidden shrink-0 flex items-center justify-center">
                  <StudentPhoto
                    photoVersionId={activeVaultStudent.photoVersionId}
                    legacyPhotoUrl={activeVaultStudent.photoUrl}
                    alt={activeVaultStudent.fullName}
                    className="w-full h-full"
                    imgClassName="w-full h-full object-cover"
                    placeholderLabel="Photo Pending"
                  />
                </div>
                <div className="space-y-1 flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-lg font-black text-[#0b235a]">
                      {activeVaultStudent.fullName}
                    </h4>
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800 text-xs font-bold">
                      <Lock className="w-3 h-3" />
                      <span>Read-Only Verified Record</span>
                    </span>
                  </div>
                  <p className="font-mono text-xs text-[#1768eb] font-bold">
                    {activeVaultStudent.loginId}
                  </p>
                  <p className="text-slate-600 font-semibold">
                    {activeVaultStudent.branch} • Batch {activeVaultStudent.batchName}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-slate-50 border border-slate-200 rounded-xl p-4">
                <div className="space-y-2">
                  <div className="text-[11px] font-extrabold uppercase tracking-wide text-slate-400">
                    Contact Details
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Student Mobile</span>
                    <span className="font-mono font-bold text-slate-900">
                      {activeVaultStudent.contactNumber}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Parent Mobile</span>
                    <span className="font-mono font-bold text-slate-900">
                      {activeVaultStudent.parentContact}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Assigned TG</span>
                    <span className="font-bold text-slate-900">
                      {activeVaultStudent.assignedTgName}
                    </span>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-extrabold uppercase tracking-wide text-slate-400">
                    Profile Verification
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Profile Status</span>
                    <span className="font-bold text-emerald-700">
                      {activeVaultStudent.profileStatusLabel}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Recovery Email</span>
                    <span className="font-mono font-bold text-slate-800">
                      {activeVaultStudent.recoveryEmailVerified
                        ? `Verified (${activeVaultStudent.recoveryEmailMasked})`
                        : 'Pending'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500">Verified On (IST)</span>
                    <span className="font-mono text-xs text-slate-700">
                      {activeVaultStudent.profileCompletedAt
                        ? formatIST(activeVaultStudent.profileCompletedAt)
                        : formatIST(activeVaultStudent.createdAt)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex justify-end pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setActiveVaultStudent(null)}
                  className="px-4 py-2 bg-[#0b235a] hover:bg-[#081a44] text-white rounded-xl text-xs font-extrabold"
                >
                  Close Vault
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TG READ-ONLY GATE PASS INSPECTION MODAL */}
      {inspectPassTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 overflow-y-auto no-print">
          <div className="bg-white rounded-2xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-200 my-6">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">Gate Pass Details</h3>
                <p className="text-xs text-yellow-400 font-mono">
                  {inspectPassTarget.gatePassNo}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectPassTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs sm:text-sm">
              <div className="flex items-start gap-4">
                <div className="w-20 h-24 bg-slate-100 rounded-xl border border-slate-300 overflow-hidden shrink-0">
                  <StudentPhoto
                    photoVersionId={inspectPassTarget.photoVersionId}
                    legacyPhotoUrl={inspectPassTarget.photoUrl}
                    alt={inspectPassTarget.studentName}
                    className="w-full h-full"
                    imgClassName="w-full h-full object-cover"
                  />
                </div>
                <div className="space-y-1 flex-1">
                  <div className="text-base font-black text-[#0b235a]">
                    {inspectPassTarget.studentName}
                  </div>
                  <div className="text-xs font-mono text-[#1768eb] font-bold">
                    {inspectPassTarget.studentLoginId}
                  </div>
                  <div className="text-xs text-slate-600 font-semibold">
                    {inspectPassTarget.branch} • Batch {inspectPassTarget.academicBatch}
                  </div>
                  <div className="text-xs text-slate-600 font-mono">
                    Parent: {inspectPassTarget.parentContact}
                  </div>
                </div>
              </div>

              <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2 text-xs">
                <div>
                  <span className="text-[11px] font-extrabold uppercase text-slate-400 block">
                    Reason for Leaving
                  </span>
                  <span className="font-bold text-slate-900 text-sm">
                    {inspectPassTarget.reason}
                  </span>
                </div>
                <div className="pt-2 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <span className="text-slate-400 block">Submitted (IST)</span>
                    <span className="font-mono font-semibold text-slate-700">
                      {formatIST(inspectPassTarget.createdAt)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">Approval Status</span>
                    <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                      <span className="font-bold text-[#0b235a]">
                        {getTgRequestDisplayStatus(inspectPassTarget).detail}
                      </span>
                      {inspectPassTarget.hodOverride === true && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-amber-300 bg-amber-50 text-amber-900 text-[11px] font-extrabold">
                          HOD override (TG absent)
                        </span>
                      )}
                    </div>
                  </div>
                  {inspectPassTarget.tgDecidedAt ? (
                    <div>
                      <span className="text-slate-400 block">TG Approved On</span>
                      <span className="font-mono font-semibold text-emerald-700">
                        {formatIST(inspectPassTarget.tgDecidedAt)}
                      </span>
                    </div>
                  ) : inspectPassTarget.hodOverride === true ? (
                    <div>
                      <span className="text-slate-400 block">TG Review</span>
                      <span className="font-semibold text-amber-800">
                        TG Absent • Bypassed by HOD
                      </span>
                    </div>
                  ) : null}
                  {inspectPassTarget.hodDecidedAt && (
                    <div>
                      <span className="text-slate-400 block">HOD Approved On</span>
                      <span className="font-mono font-semibold text-emerald-700">
                        {formatIST(inspectPassTarget.hodDecidedAt)}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setInspectPassTarget(null)}
                  className="px-4 py-2 border border-slate-300 rounded-xl text-xs font-extrabold text-slate-700 hover:bg-slate-50"
                >
                  Close
                </button>
                {inspectPassTarget.status === 'PENDING_TG' && (
                  <>
                    <button
                      type="button"
                      disabled={busyId === inspectPassTarget.id}
                      onClick={() => {
                        const target = inspectPassTarget;
                        setInspectPassTarget(null);
                        setRejectConfirmTarget(target);
                      }}
                      className="px-4 py-2 border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-xl text-xs font-extrabold disabled:opacity-50"
                    >
                      Reject
                    </button>
                    <button
                      type="button"
                      disabled={busyId === inspectPassTarget.id}
                      onClick={async () => {
                        const target = inspectPassTarget;
                        onTgApprove(target);
                        setInspectPassTarget(null);
                      }}
                      className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-extrabold disabled:opacity-50"
                    >
                      {busyId === inspectPassTarget.id ? 'Processing…' : 'Approve to HOD'}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TG IN-PAGE REJECT CONFIRMATION MODAL (FULL PURGE, NO REASON FIELD) */}
      {rejectConfirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 no-print">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="tg-reject-confirm-title"
            className="bg-white rounded-2xl max-w-md w-full overflow-hidden shadow-2xl border border-slate-200"
          >
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />
                <div>
                  <h3 id="tg-reject-confirm-title" className="font-bold text-sm sm:text-base">
                    Reject Gate Pass Request
                  </h3>
                  <p className="text-xs text-yellow-400 font-mono">
                    {rejectConfirmTarget.gatePassNo}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={busyId === rejectConfirmTarget.id}
                onClick={() => setRejectConfirmTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs sm:text-sm">
              <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 font-semibold leading-relaxed">
                Reject and delete this request? The student can create a new request. This cannot be undone.
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1.5 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Student</span>
                  <span className="font-extrabold text-[#0b235a]">
                    {rejectConfirmTarget.studentName}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Branch / Batch</span>
                  <span className="font-bold text-slate-800">
                    {rejectConfirmTarget.branch} • {rejectConfirmTarget.academicBatch}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Reason</span>
                  <span className="font-semibold text-slate-800 text-right truncate max-w-[220px]">
                    {rejectConfirmTarget.reason}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={busyId === rejectConfirmTarget.id}
                  onClick={() => setRejectConfirmTarget(null)}
                  className="px-4 py-2 border border-slate-300 rounded-xl text-xs font-extrabold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyId === rejectConfirmTarget.id}
                  onClick={async () => {
                    const target = rejectConfirmTarget;
                    await onTgReject?.(target);
                    setRejectConfirmTarget(null);
                  }}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-extrabold shadow-xs transition-all disabled:opacity-50"
                >
                  {busyId === rejectConfirmTarget.id
                    ? 'Rejecting…'
                    : 'Confirm Reject'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
