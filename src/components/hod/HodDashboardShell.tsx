import React, { useMemo, useState } from 'react';
import {
  Activity,
  Home,
  FolderPlus,
  GraduationCap,
  Users,
  User,
  LogOut,
  Menu,
  X,
  Calendar,
  AlertTriangle,
  Clock,
  CheckCircle2,
  Hourglass,
  Search,
  ArrowRight,
  History,
  Eye,
  RotateCcw,
  Shield,
} from 'lucide-react';
import {
  AcademicBatch,
  GatePassRequest,
  HodRefreshTarget,
  TGProfile,
  UserAccount,
} from '../../types';
import { formatIST } from '../../utils/date';
import { filterPendingHodRequests } from '../../utils/historyFilters';
import type { StreamSyncMetadata } from '../../services/cache';
import { SyncStatusBadge } from '../common/SyncStatusBadge';
import { LiveClock } from '../common/LiveClock';
import { CacheDiagnosticsModal } from './CacheDiagnosticsModal';
import { StudentsManagementView } from './StudentsManagementView';
import { TGsManagementView } from './TGsManagementView';
import { GuardsManagementView } from './GuardsManagementView';
import { HodGatePassHistoryView } from './HodGatePassHistoryView';

export type HodSection = 'HOME' | 'HISTORY' | 'STUDENTS' | 'TGS' | 'GUARDS';
export type HodHomeTab = 'PENDING_APPROVAL' | 'ALL_REQUESTS';

interface HodDashboardShellProps {
  currentUser: UserAccount;
  currentTime?: string;
  syncMeta?: StreamSyncMetadata;
  actionError: string | null;
  onDismissActionError: () => void;
  onLogout: () => void;
  hodSection: HodSection;
  onChangeHodSection: (section: HodSection) => void;
  hodHomeTab: HodHomeTab;
  onChangeHodHomeTab: (tab: HodHomeTab) => void;
  onOpenCreateBatch: () => void;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  staleHodUsers?: UserAccount[];
  totalStudents: number;
  totalTGs: number;
  pendingTgCount: number;
  pendingHodCount: number;
  approvedTodayCount: number;
  expiredOrPastCount: number;
  pendingHodRequests: GatePassRequest[];
  pendingTgRequests: GatePassRequest[];
  allRequests: GatePassRequest[];
  busyId: string | null;
  onInspectPass: (req: GatePassRequest) => void;
  onHodOverrideActivate?: (req: GatePassRequest) => Promise<void> | void;
  batches: AcademicBatch[];
  tgs: TGProfile[];
  hasMoreHistory?: boolean;
  loadingMoreHistory?: boolean;
  onLoadMoreHistory?: () => void;
  onRefreshHodData?: (domains?: HodRefreshTarget[]) => void | Promise<void>;
  notificationBell?: React.ReactNode;
  notificationBanner?: React.ReactNode;
  pendingAlertControl?: React.ReactNode;
  onOpenEditProfile?: () => void;
}

export const HodDashboardShell: React.FC<HodDashboardShellProps> = ({
  currentUser,
  currentTime: _currentTime,
  syncMeta,
  actionError,
  onDismissActionError,
  onLogout,
  hodSection,
  onChangeHodSection,
  hodHomeTab,
  onChangeHodHomeTab,
  onOpenCreateBatch,
  searchQuery,
  onChangeSearchQuery,
  totalStudents,
  totalTGs,
  pendingTgCount,
  pendingHodCount,
  approvedTodayCount,
  expiredOrPastCount,
  pendingHodRequests,
  pendingTgRequests,
  allRequests,
  busyId,
  onInspectPass,
  onHodOverrideActivate,
  batches,
  tgs,
  hasMoreHistory = false,
  loadingMoreHistory = false,
  onLoadMoreHistory,
  onRefreshHodData,
  notificationBell,
  notificationBanner,
  pendingAlertControl,
  onOpenEditProfile,
}) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [desktopSidebarCollapsed, setDesktopSidebarCollapsed] = useState(false);
  const [pendingSearchQuery, setPendingSearchQuery] = useState('');
  const [pendingPageSize, setPendingPageSize] = useState(25);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [overrideConfirmTarget, setOverrideConfirmTarget] = useState<GatePassRequest | null>(null);

  const filteredPendingHodRequests = useMemo(
    () => filterPendingHodRequests(pendingHodRequests, pendingSearchQuery),
    [pendingHodRequests, pendingSearchQuery]
  );
  const visiblePendingHodRequests = useMemo(
    () => filteredPendingHodRequests.slice(0, pendingPageSize),
    [filteredPendingHodRequests, pendingPageSize]
  );
  const filteredPendingTgRequests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return pendingTgRequests;
    return pendingTgRequests.filter(
      (r) =>
        r.studentName.toLowerCase().includes(q) ||
        r.gatePassNo.toLowerCase().includes(q) ||
        r.tgName.toLowerCase().includes(q)
    );
  }, [pendingTgRequests, searchQuery]);

  const navItems: ReadonlyArray<{
    id: HodSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'HOME', label: 'Dashboard', icon: Home },
    { id: 'HISTORY', label: 'Gate Pass History', icon: History },
    { id: 'STUDENTS', label: 'Manage Students', icon: GraduationCap },
    { id: 'TGS', label: 'Manage TGs', icon: Users },
    { id: 'GUARDS', label: 'Manage Guards', icon: Shield },
  ];

  const handleToggleSidebar = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setMobileMenuOpen((prev) => !prev);
    } else {
      setDesktopSidebarCollapsed((prev) => !prev);
    }
  };

  const handleNavClick = (section: HodSection) => {
    onChangeHodSection(section);
    setMobileMenuOpen(false);
  };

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

      {/* Navigation Links (Strictly Existing HOD Controls Only) */}
      <nav className="flex-1 px-3.5 py-5 space-y-2 overflow-y-auto">
        <button
          type="button"
          onClick={() => handleNavClick('HOME')}
          className={`w-full flex items-center justify-between px-4 py-3 rounded-xl text-[15px] font-bold transition-all ${
            hodSection === 'HOME'
              ? 'bg-gradient-to-r from-[#1768eb] to-[#2980ff] text-white shadow-md shadow-blue-950/40 font-extrabold'
              : 'text-blue-100 hover:bg-white/10 hover:text-white'
          }`}
        >
          <span className="flex items-center gap-3">
            <Home className="w-[18px] h-[18px] shrink-0" />
            <span>Dashboard</span>
          </span>
          {pendingHodCount > 0 && (
            <span className="text-xs font-extrabold px-2.5 py-0.5 rounded-full bg-rose-500 text-white tabular-nums">
              {pendingHodCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => {
            onOpenCreateBatch();
            setMobileMenuOpen(false);
          }}
          className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-[15px] font-bold text-blue-100 hover:bg-white/10 hover:text-white transition-all"
        >
          <FolderPlus className="w-[18px] h-[18px] shrink-0" />
          <span>Create Batch</span>
        </button>

        {navItems
          .filter((item) => item.id !== 'HOME')
          .map((item) => {
            const Icon = item.icon;
            const active = hodSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`w-full flex items-center gap-3 px-4 py-3 rounded-xl text-[15px] font-bold transition-all ${
                  active
                    ? 'bg-gradient-to-r from-[#1768eb] to-[#2980ff] text-white shadow-md shadow-blue-950/40 font-extrabold'
                    : 'text-blue-100 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="w-[18px] h-[18px] shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
      </nav>

      {/* Bottom Profile Card + Edit Profile + Logout */}
      <div className="p-3.5 border-t border-white/10 space-y-2.5">
        <div className="bg-white/[0.1] border border-white/15 rounded-2xl p-3.5 flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-white text-[#1768eb] flex items-center justify-center shrink-0 shadow-sm">
            <User className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <span className="text-xs text-blue-100/90 font-semibold block leading-none">
              Welcome,
            </span>
            <span className="text-[15px] font-extrabold text-white block mt-1 truncate">
              {currentUser.displayName}
            </span>
            <span className="text-xs text-blue-100/90 font-bold block truncate">{currentUser.loginId}</span>
          </div>
        </div>

        {onOpenEditProfile && (
          <button
            type="button"
            onClick={() => {
              onOpenEditProfile();
              setMobileMenuOpen(false);
            }}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-white/15 hover:bg-white/25 text-white text-sm font-extrabold transition-colors"
          >
            <User className="w-4 h-4 text-[#FFBE16]" />
            <span>Edit Profile</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            setDiagnosticsOpen(true);
            setMobileMenuOpen(false);
          }}
          className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl bg-white/10 hover:bg-white/20 text-blue-100 text-xs font-bold transition-colors"
        >
          <Activity className="w-3.5 h-3.5 text-emerald-300" />
          <span>Cache &amp; Sync Status</span>
        </button>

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

  const sectionSubtitle =
    hodSection === 'HOME'
      ? 'SISTec College - Digital Gate Pass System'
      : hodSection === 'HISTORY'
      ? 'SISTec College - Gate Pass History'
      : hodSection === 'STUDENTS'
      ? 'SISTec College - Student Directory & Batch Roster'
      : hodSection === 'TGS'
      ? 'SISTec College - Teacher Guardian Administration'
      : 'SISTec College - Security Guard Access Management';

  return (
    <div
      className="min-h-screen bg-[#f4f7fc] flex font-['Plus_Jakarta_Sans','Inter',sans-serif] selection:bg-blue-600 selection:text-white"
    >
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
                HOD Dashboard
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



          {/* 1. HOME / DASHBOARD OVERVIEW */}
          {hodSection === 'HOME' && (
            <div className="space-y-6">
              {/* Campus Hero Banner (Exact Campus Photo & Reference Layout) */}
              <div className="relative overflow-hidden rounded-2xl border border-blue-200/80 bg-[#eaf3ff] shadow-sm h-44 sm:h-52 lg:h-[212px]">
                <img
                  src="/assets/aistudio/image_04a2def7.png"
                  alt="SISTec Campus"
                  referrerPolicy="no-referrer"
                  className="absolute inset-y-0 right-0 w-full md:w-[68%] h-full object-cover object-center"
                />

                {/* Smooth Left Scrim Blending Into Campus Photo */}
                <div className="absolute inset-0 bg-gradient-to-r from-[#eaf3ff] via-[#eaf3ff]/94 md:via-[#eaf3ff]/90 md:via-[44%] to-[#eaf3ff]/30 md:to-transparent" />

                {/* Bottom Curved Gold & Deep Navy Accent Stripe */}
                <svg
                  viewBox="0 0 1200 36"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  className="absolute bottom-0 inset-x-0 w-full h-4 sm:h-5 pointer-events-none"
                >
                  <path
                    d="M0,12 Q420,34 1200,4 L1200,36 L0,36 Z"
                    fill="#d9a426"
                    opacity="0.92"
                  />
                  <path
                    d="M0,20 Q460,36 1200,14 L1200,36 L0,36 Z"
                    fill="#082468"
                  />
                </svg>

                {/* Hero Headline */}
                <div className="relative z-10 h-full flex flex-col justify-center px-6 sm:px-10 max-w-2xl">
                  <h3 className="font-['Plus_Jakarta_Sans','Inter',sans-serif] font-black tracking-tight text-3xl sm:text-4xl lg:text-[42px] text-[#082468] leading-tight drop-shadow-[0_1px_2px_rgba(255,255,255,0.95)]">
                    Secure. Smart. Digital.
                  </h3>
                  <p className="mt-2 text-base sm:text-lg font-extrabold text-[#0e2d73]">
                    Manage Gate Passes with Confidence
                  </p>
                </div>
              </div>

              {/* Real Live KPI Strip (Reference Pastel Cards — Zero Fake Metrics) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                {/* Total Students */}
                <div className="bg-[#ebf3ff] border border-[#d4e3ff] rounded-2xl p-5 shadow-xs flex items-start gap-4">
                  <div className="w-12 h-12 rounded-full bg-[#cfe1ff] text-[#1768eb] flex items-center justify-center shrink-0">
                    <GraduationCap className="w-6 h-6" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-sm font-bold text-[#1d315c] block">
                      Total Students
                    </span>
                    <span className="text-3xl sm:text-[34px] font-black text-[#082056] tabular-nums block mt-1 leading-none">
                      {totalStudents}
                    </span>
                    <button
                      type="button"
                      onClick={() => onChangeHodSection('STUDENTS')}
                      className="mt-2 inline-flex items-center gap-1 text-[13px] font-extrabold text-[#1768eb] hover:underline"
                    >
                      <span>Manage Students</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Total TGs */}
                <div className="bg-[#f4edff] border border-[#e3d4ff] rounded-2xl p-5 shadow-xs flex items-start gap-4">
                  <div className="w-12 h-12 rounded-full bg-[#e2cfff] text-[#7c3aed] flex items-center justify-center shrink-0">
                    <Users className="w-6 h-6" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-sm font-bold text-[#1d315c] block">Total TGs</span>
                    <span className="text-3xl sm:text-[34px] font-black text-[#082056] tabular-nums block mt-1 leading-none">
                      {totalTGs}
                    </span>
                    <button
                      type="button"
                      onClick={() => onChangeHodSection('TGS')}
                      className="mt-2 inline-flex items-center gap-1 text-[13px] font-extrabold text-[#7c3aed] hover:underline"
                    >
                      <span>Manage TGs</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Pending HOD Approval */}
                <div className="bg-[#eafaf2] border border-[#ccefd9] rounded-2xl p-5 shadow-xs flex items-start gap-4">
                  <div className="w-12 h-12 rounded-full bg-[#c4edd7] text-[#059669] flex items-center justify-center shrink-0">
                    <Hourglass className="w-6 h-6" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-sm font-bold text-[#1d315c] block">
                      HOD Queue
                    </span>
                    <span className="text-3xl sm:text-[34px] font-black text-[#082056] tabular-nums block mt-1 leading-none">
                      {pendingHodCount}
                    </span>
                    <button
                      type="button"
                      onClick={() => onChangeHodHomeTab('PENDING_APPROVAL')}
                      className="mt-2 inline-flex items-center gap-1 text-[13px] font-extrabold text-[#047857] hover:underline"
                    >
                      <span>View Details</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Approved Passes */}
                <div className="bg-[#fff5ea] border border-[#fce3c5] rounded-2xl p-5 shadow-xs flex items-start gap-4">
                  <div className="w-12 h-12 rounded-full bg-[#fcddb8] text-[#d97706] flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-sm font-bold text-[#1d315c] block">
                      Approved Passes
                    </span>
                    <span className="text-3xl sm:text-[34px] font-black text-[#082056] tabular-nums block mt-1 leading-none">
                      {approvedTodayCount}
                    </span>
                    <span className="mt-2 block text-[13px] font-bold text-slate-700 tabular-nums">
                      {expiredOrPastCount} expired passes
                    </span>
                  </div>
                </div>

                {/* Pending TG Review */}
                <div className="bg-[#eaf6f8] border border-[#cce8ee] rounded-2xl p-5 shadow-xs flex items-start gap-4">
                  <div className="w-12 h-12 rounded-full bg-[#c4e8ef] text-[#0891b2] flex items-center justify-center shrink-0">
                    <Clock className="w-6 h-6" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-sm font-bold text-[#1d315c] block">
                      Pending TG
                    </span>
                    <span className="text-3xl sm:text-[34px] font-black text-[#082056] tabular-nums block mt-1 leading-none">
                      {pendingTgCount}
                    </span>
                    <button
                      type="button"
                      onClick={() => onChangeHodHomeTab('ALL_REQUESTS')}
                      className="mt-2 inline-flex items-center gap-1 text-[13px] font-extrabold text-[#0e7490] hover:underline"
                    >
                      <span>View All</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Gate Pass Requests Workspace (Preserves Existing Pending Approval & All Requests Tabs) */}
              <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-lg sm:text-xl font-black text-[#0b235a]">
                      Gate Pass Requests
                    </h3>
                    <p className="text-sm font-semibold text-slate-600 mt-0.5">
                      {hodHomeTab === 'PENDING_APPROVAL'
                        ? 'TG-approved requests awaiting final HOD authorization'
                        : 'Student-submitted requests currently awaiting Teacher Guardian review'}
                    </p>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => onChangeHodHomeTab('PENDING_APPROVAL')}
                      className={`px-4 py-2.5 rounded-xl text-sm font-extrabold transition-all tabular-nums ${
                        hodHomeTab === 'PENDING_APPROVAL'
                          ? 'bg-[#1768eb] text-white shadow-sm'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80'
                      }`}
                    >
                      Pending Approval ({pendingHodCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeHodHomeTab('ALL_REQUESTS')}
                      className={`px-4 py-2.5 rounded-xl text-sm font-extrabold transition-all tabular-nums ${
                        hodHomeTab === 'ALL_REQUESTS'
                          ? 'bg-[#1768eb] text-white shadow-sm'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80'
                      }`}
                    >
                      All Requests ({pendingTgCount})
                    </button>
                  </div>
                </div>

                {/* Tab A: Pending Approval (PENDING_HOD structured row-wise table + search) */}
                {hodHomeTab === 'PENDING_APPROVAL' && (
                  <div>
                    <div className="px-6 py-4 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                      <div className="relative flex-1 min-w-[240px] max-w-md">
                        <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
                        <input
                          type="text"
                          value={pendingSearchQuery}
                          onChange={(e) => {
                            setPendingSearchQuery(e.target.value);
                            setPendingPageSize(25);
                          }}
                          placeholder="Search student name, institutional ID, branch, or TG…"
                          className="w-full text-sm font-medium pl-10 pr-8 py-2.5 bg-white border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-[#1768eb]"
                        />
                        {pendingSearchQuery && (
                          <button
                            type="button"
                            onClick={() => setPendingSearchQuery('')}
                            aria-label="Clear pending search"
                            className="absolute right-2.5 top-2.5 p-0.5 text-slate-400 hover:text-slate-700"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>

                      <span className="text-xs font-extrabold text-slate-700 tabular-nums">
                        {filteredPendingHodRequests.length} awaiting HOD approval
                      </span>
                    </div>

                    {pendingHodRequests.length === 0 ? (
                      <div className="p-10 text-center text-sm font-semibold text-slate-500 space-y-2">
                        <CheckCircle2 className="w-11 h-11 text-emerald-500 mx-auto" />
                        <p className="font-black text-lg text-[#0b235a]">
                          Pending Approval Queue is Clear
                        </p>
                        <p>All Teacher Guardian-approved gate passes have been processed.</p>
                      </div>
                    ) : filteredPendingHodRequests.length === 0 ? (
                      <div className="p-10 text-center text-sm font-semibold text-slate-500 space-y-3">
                        <p className="font-black text-base text-[#0b235a]">
                          No Pending Requests Match &ldquo;{pendingSearchQuery}&rdquo;
                        </p>
                        <button
                          type="button"
                          onClick={() => setPendingSearchQuery('')}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-extrabold text-[#0b235a]"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Reset Search</span>
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-sm">
                            <thead className="bg-[#f4f7fc] text-[#0b235a] text-[12px] font-extrabold uppercase tracking-wide border-b border-slate-200">
                              <tr>
                                <th className="px-4 py-3.5">Student Name</th>
                                <th className="px-4 py-3.5">Institutional ID</th>
                                <th className="px-4 py-3.5">Branch</th>
                                <th className="px-4 py-3.5">Assigned TG</th>
                                <th className="px-4 py-3.5">TG Approval Status</th>
                                <th className="px-4 py-3.5">Request Date (IST)</th>
                                <th className="px-4 py-3.5">Current Status</th>
                                <th className="px-4 py-3.5 text-right">Action</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 text-[13px] font-semibold text-slate-700">
                              {visiblePendingHodRequests.map((req) => (
                                <tr
                                  key={req.id}
                                  className="hover:bg-[#f8faff] transition-colors"
                                >
                                  <td className="px-4 py-3.5">
                                    <div className="flex items-center gap-3">
                                      <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-200 text-[#0b235a] flex items-center justify-center font-black text-xs shrink-0">
                                        {req.studentName
                                          .split(/\s+/)
                                          .filter(Boolean)
                                          .slice(0, 2)
                                          .map((part) => part[0]?.toUpperCase() || '')
                                          .join('') || 'ST'}
                                      </div>
                                      <div className="min-w-0">
                                        <div className="font-extrabold text-[#0b235a] truncate max-w-[180px]">
                                          {req.studentName}
                                        </div>
                                        <div className="font-mono text-[11px] font-bold text-[#1768eb] tabular-nums">
                                          {req.gatePassNo}
                                        </div>
                                      </div>
                                    </div>
                                  </td>
                                  <td className="px-4 py-3.5 font-mono text-xs text-slate-700 whitespace-nowrap">
                                    {req.studentLoginId}
                                  </td>
                                  <td className="px-4 py-3.5">
                                    <div className="text-slate-800">{req.branch}</div>
                                    <div className="text-[11px] font-mono text-slate-500">
                                      Batch: {req.academicBatch}
                                    </div>
                                  </td>
                                  <td className="px-4 py-3.5 text-slate-800 font-bold whitespace-nowrap">
                                    {req.tgName}
                                  </td>
                                  <td className="px-4 py-3.5 whitespace-nowrap">
                                    <span className="inline-block px-2.5 py-1 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800 text-xs font-extrabold">
                                      TG Approved
                                    </span>
                                    {req.tgDecidedAt && (
                                      <span className="block font-mono text-[11px] text-slate-500 mt-0.5 tabular-nums">
                                        {formatIST(req.tgDecidedAt)}
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-4 py-3.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                                    {formatIST(req.createdAt)}
                                  </td>
                                  <td className="px-4 py-3.5 whitespace-nowrap">
                                    <span className="inline-block px-2.5 py-1 rounded-md border border-blue-200 bg-blue-50 text-blue-800 text-xs font-extrabold">
                                      Pending HOD
                                    </span>
                                  </td>
                                  <td className="px-4 py-3.5 text-right whitespace-nowrap">
                                    <button
                                      type="button"
                                      onClick={() => onInspectPass(req)}
                                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1768eb] hover:bg-[#1255c7] text-white rounded-xl text-xs font-extrabold shadow-xs transition-all"
                                    >
                                      <Eye className="w-3.5 h-3.5" />
                                      <span>Open Pass</span>
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>

                        {filteredPendingHodRequests.length > visiblePendingHodRequests.length && (
                          <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between text-xs font-bold text-slate-600">
                            <span className="tabular-nums">
                              Showing {visiblePendingHodRequests.length} of{' '}
                              {filteredPendingHodRequests.length} pending requests
                            </span>
                            <button
                              type="button"
                              onClick={() => setPendingPageSize((prev) => prev + 25)}
                              className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] font-extrabold"
                            >
                              Load 25 More
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* Tab B: All Requests (Strictly PENDING_TG awaiting TG review) */}
                {hodHomeTab === 'ALL_REQUESTS' && (
                  <div>
                    <div className="px-6 py-4 bg-slate-50/70 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                      <div className="relative flex-1 min-w-[220px] max-w-md">
                        <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-3" />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(e) => onChangeSearchQuery(e.target.value)}
                          placeholder="Search student, TG, or pass #…"
                          className="w-full text-sm font-medium pl-10 pr-3.5 py-2.5 bg-white border border-slate-300 rounded-xl outline-none focus:ring-2 focus:ring-[#1768eb]"
                        />
                      </div>
                      <span className="text-xs font-extrabold text-amber-900 bg-amber-100/80 border border-amber-200 px-3.5 py-1.5 rounded-full">
                        Status: Pending TG Review
                      </span>
                    </div>

                    {pendingTgRequests.length === 0 ? (
                      <div className="p-10 text-center text-sm font-semibold text-slate-500">
                        No student requests are currently waiting for Teacher Guardian review.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                          <thead className="bg-[#f4f7fc] text-[#0b235a] text-[13px] font-extrabold uppercase tracking-wide border-b border-slate-200">
                            <tr>
                              <th className="px-5 py-3.5"># Pass No.</th>
                              <th className="px-5 py-3.5">Student</th>
                              <th className="px-5 py-3.5">Branch / Batch</th>
                              <th className="px-5 py-3.5">Assigned TG</th>
                              <th className="px-5 py-3.5">Purpose</th>
                              <th className="px-5 py-3.5">Status</th>
                              <th className="px-5 py-3.5">Requested On (IST)</th>
                              <th className="px-5 py-3.5 text-right">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 font-semibold text-slate-700">
                            {filteredPendingTgRequests.map((req) => (
                                <tr key={req.id} className="hover:bg-[#f8faff] transition-colors">
                                  <td className="px-5 py-3.5 font-mono font-extrabold text-[#1768eb]">
                                    {req.gatePassNo}
                                  </td>
                                  <td className="px-5 py-3.5 font-extrabold text-[#0b235a]">
                                    {req.studentName}
                                  </td>
                                  <td className="px-5 py-3.5 text-slate-700">
                                    {req.branch} • {req.academicBatch}
                                  </td>
                                  <td className="px-5 py-3.5 text-slate-800 font-bold">
                                    {req.tgName}
                                  </td>
                                  <td className="px-5 py-3.5 text-slate-700 max-w-xs truncate">
                                    {req.reason}
                                  </td>
                                  <td className="px-5 py-3.5">
                                    <span className="inline-flex px-3 py-1 rounded-full text-xs font-extrabold bg-[#fff1d6] text-[#b45309]">
                                      Pending TG
                                    </span>
                                  </td>
                                  <td className="px-5 py-3.5 font-mono text-xs font-bold text-slate-600 tabular-nums whitespace-nowrap">
                                    {formatIST(req.createdAt)}
                                  </td>
                                  <td className="px-5 py-3.5 text-right whitespace-nowrap">
                                    <button
                                      type="button"
                                      disabled={busyId === req.id}
                                      onClick={() => setOverrideConfirmTarget(req)}
                                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-extrabold shadow-xs transition-all disabled:opacity-50"
                                    >
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      <span>
                                        {busyId === req.id
                                          ? 'Activating…'
                                          : 'Activate Pass (TG absent)'}
                                      </span>
                                    </button>
                                  </td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 2. GATE PASS HISTORY */}
          {hodSection === 'HISTORY' && (
            <HodGatePassHistoryView
              hodUid={currentUser.uid}
              allRequests={allRequests}
              tgs={tgs}
              onOpenPass={onInspectPass}
              hasMoreServerHistory={hasMoreHistory}
              loadingMoreHistory={loadingMoreHistory}
              onLoadMoreHistory={onLoadMoreHistory}
            />
          )}

          {/* 3. STUDENTS MANAGEMENT */}
          {hodSection === 'STUDENTS' && (
            <StudentsManagementView
              batches={batches}
              tgs={tgs}
              allRequests={allRequests}
              hodUid={currentUser.uid}
              hodName={currentUser.displayName}
              onDataMutated={onRefreshHodData}
            />
          )}

          {/* 5. TGs MANAGEMENT */}
          {hodSection === 'TGS' && (
            <TGsManagementView
              tgDirectory={tgs}
              batches={batches}
              allRequests={allRequests}
              hodUid={currentUser.uid}
              hodName={currentUser.displayName}
              onDataMutated={onRefreshHodData}
            />
          )}

          {/* 6. GUARDS MANAGEMENT */}
          {hodSection === 'GUARDS' && (
            <GuardsManagementView
              hodEmail={currentUser.loginId}
              onDataMutated={onRefreshHodData}
            />
          )}
        </main>
      </div>

      <CacheDiagnosticsModal
        isOpen={diagnosticsOpen}
        onClose={() => setDiagnosticsOpen(false)}
        onClearLocalCaches={() =>
          void onRefreshHodData?.(['batches', 'tgs', 'counts', 'staleHods'])
        }
      />

      {overrideConfirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="hod-override-confirm-title"
            className="bg-white rounded-2xl max-w-md w-full overflow-hidden shadow-2xl border border-slate-200"
          >
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
                <div>
                  <h3 id="hod-override-confirm-title" className="font-bold text-sm sm:text-base">
                    Activate Pass (TG absent)
                  </h3>
                  <p className="text-xs text-yellow-400 font-mono">
                    {overrideConfirmTarget.gatePassNo}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={busyId === overrideConfirmTarget.id}
                onClick={() => setOverrideConfirmTarget(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs sm:text-sm">
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 font-semibold leading-relaxed">
                The assigned TG has not approved this request. Activating will create a 30-minute pass directly.
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1.5 text-xs">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Student</span>
                  <span className="font-extrabold text-[#0b235a]">
                    {overrideConfirmTarget.studentName}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Assigned TG</span>
                  <span className="font-bold text-slate-800">
                    {overrideConfirmTarget.tgName}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500">Purpose</span>
                  <span className="font-semibold text-slate-800 text-right truncate max-w-[220px]">
                    {overrideConfirmTarget.reason}
                  </span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={busyId === overrideConfirmTarget.id}
                  onClick={() => setOverrideConfirmTarget(null)}
                  className="px-4 py-2 border border-slate-300 rounded-xl text-xs font-extrabold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyId === overrideConfirmTarget.id}
                  onClick={async () => {
                    const target = overrideConfirmTarget;
                    await onHodOverrideActivate?.(target);
                    setOverrideConfirmTarget(null);
                  }}
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-extrabold shadow-xs transition-all disabled:opacity-50"
                >
                  {busyId === overrideConfirmTarget.id
                    ? 'Activating Pass…'
                    : 'Confirm & Activate (30m)'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
