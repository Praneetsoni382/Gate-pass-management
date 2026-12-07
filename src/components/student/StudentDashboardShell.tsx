import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ClipboardList,
  DoorOpen,
  FileText,
  Home,
  Lock,
  LogOut,
  PlusCircle,
  ShieldCheck,
  User,
  AlertTriangle,
  ArrowRight,
  X,
} from 'lucide-react';
import { GatePassRequest, StudentProfile, UserAccount } from '../../types';
import { formatIST } from '../../utils/date';
import { getEstimatedServerNow } from '../../utils/serverTime';
import { isPassLogicallyExpired } from '../../services/passService';
import { firestoreCacheService, type StreamSyncMetadata } from '../../services/cache';
import { SyncStatusBadge } from '../common/SyncStatusBadge';
import { LiveClock } from '../common/LiveClock';
import { DigitalGatePassView } from '../pass/DigitalGatePassView';
import { StudentPhoto } from '../common/StudentPhoto';

export type StudentTab = 'ACTIVE_PASS' | 'MY_REQUESTS' | 'PROFILE';
type RequestFilter = 'ALL' | 'PENDING' | 'APPROVED' | 'PAST';

interface StudentDashboardShellProps {
  currentUser: UserAccount;
  currentTime?: string;
  serverNowMs?: number;
  syncMeta?: StreamSyncMetadata;
  actionError: string | null;
  onDismissActionError: () => void;
  onLogout: () => void;
  studentProfile: StudentProfile | null;
  effectiveStudentProfile: StudentProfile;
  studentRequests: GatePassRequest[];
  activeStudentPass: GatePassRequest | undefined;
  latestStudentRequest: GatePassRequest | undefined;
  studentTab: StudentTab;
  onChangeStudentTab: (tab: StudentTab) => void;
  onOpenSetupProfile: () => void;
  onOpenCreateRequest: () => void;
  hasMoreHistory?: boolean;
  loadingMoreHistory?: boolean;
  onLoadMoreHistory?: () => void;
  notificationBell?: React.ReactNode;
  notificationBanner?: React.ReactNode;
}

export const StudentDashboardShell: React.FC<StudentDashboardShellProps> = ({
  currentUser,
  currentTime: _currentTime,
  serverNowMs,
  syncMeta,
  actionError,
  onDismissActionError,
  onLogout,
  studentProfile,
  effectiveStudentProfile,
  studentRequests,
  activeStudentPass,
  latestStudentRequest,
  studentTab,
  onChangeStudentTab,
  onOpenSetupProfile,
  onOpenCreateRequest,
  hasMoreHistory = false,
  loadingMoreHistory = false,
  onLoadMoreHistory,
  notificationBell,
  notificationBanner,
}) => {
  const [requestFilter, setRequestFilter] = useState<RequestFilter>('ALL');
  const [expandedReqId, setExpandedReqId] = useState<string | null>(
    studentRequests[0]?.id || null
  );
  const effectiveNowMs = serverNowMs ?? getEstimatedServerNow();

  useEffect(() => {
    let active = true;
    void firestoreCacheService
      .getUiPref<RequestFilter>(currentUser.uid, 'studentRequestFilter', 'ALL')
      .then((saved) => {
        if (active && saved) setRequestFilter(saved);
      });
    return () => {
      active = false;
    };
  }, [currentUser.uid]);

  useEffect(() => {
    void firestoreCacheService.setUiPref(
      currentUser.uid,
      'studentRequestFilter',
      requestFilter
    );
  }, [currentUser.uid, requestFilter]);

  const hasPendingRequest = Boolean(
    latestStudentRequest &&
      (latestStudentRequest.status === 'PENDING_TG' ||
        latestStudentRequest.status === 'PENDING_HOD')
  );

  const pendingCount = useMemo(
    () =>
      studentRequests.filter(
        (r) => r.status === 'PENDING_TG' || r.status === 'PENDING_HOD'
      ).length,
    [studentRequests]
  );

  const approvedCount = useMemo(
    () =>
      studentRequests.filter(
        (r) => r.status === 'APPROVED_ACTIVE' && !isPassLogicallyExpired(r, effectiveNowMs)
      ).length,
    [studentRequests, effectiveNowMs]
  );

  const pastCount = useMemo(
    () =>
      studentRequests.filter(
        (r) =>
          r.status === 'EXPIRED' ||
          isPassLogicallyExpired(r, effectiveNowMs) ||
          r.status === 'REJECTED_TG' ||
          r.status === 'REJECTED_HOD'
      ).length,
    [studentRequests, effectiveNowMs]
  );

  const filteredRequests = useMemo(() => {
    if (requestFilter === 'ALL') return studentRequests;
    if (requestFilter === 'PENDING') {
      return studentRequests.filter(
        (r) => r.status === 'PENDING_TG' || r.status === 'PENDING_HOD'
      );
    }
    if (requestFilter === 'APPROVED') {
      return studentRequests.filter(
        (r) => r.status === 'APPROVED_ACTIVE' && !isPassLogicallyExpired(r, effectiveNowMs)
      );
    }
    return studentRequests.filter(
      (r) =>
        r.status === 'EXPIRED' ||
        isPassLogicallyExpired(r, effectiveNowMs) ||
        r.status === 'REJECTED_TG' ||
        r.status === 'REJECTED_HOD'
    );
  }, [studentRequests, requestFilter, effectiveNowMs]);

  const handleRequestAction = () => {
    if (!studentProfile) {
      onOpenSetupProfile();
    } else {
      onOpenCreateRequest();
    }
  };

  return (
    <div className="min-h-screen bg-[#f2f6fc] flex flex-col font-['Plus_Jakarta_Sans','Inter',sans-serif] selection:bg-blue-600 selection:text-white">
      {/* ── Top Royal Campus Hero Header (Scrolls Naturally — Keeps Sticky Budget Clean) ── */}
      <header className="relative overflow-hidden bg-[#061d54] text-white pb-14 sm:pb-16 no-print">
        {/* Exact SISTec Campus Photo Backdrop */}
        <img
          src="/assets/aistudio/image_04a2def7.png"
          alt="SISTec Campus"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover object-center opacity-35"
        />
        <div className="absolute inset-0 bg-gradient-to-br from-[#041744]/95 via-[#092d7e]/88 to-[#1347b2]/80" />

        {/* Subtle Curved Gold & Navy Accent at Header Base */}
        <svg
          viewBox="0 0 1200 44"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="absolute bottom-0 inset-x-0 w-full h-5 sm:h-6 pointer-events-none"
        >
          <path
            d="M0,18 Q480,44 1200,8 L1200,44 L0,44 Z"
            fill="#eab308"
            opacity="0.9"
          />
          <path
            d="M0,26 Q520,44 1200,18 L1200,44 L0,44 Z"
            fill="#f2f6fc"
          />
        </svg>

        <div className="relative z-10 max-w-5xl mx-auto px-4 sm:px-6 pt-3.5 sm:pt-4 space-y-5">
          {/* Top Navigation Strip */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
              <div className="bg-white rounded-xl p-1 shadow-md shrink-0">
                <img
                  src="/assets/aistudio/image_c7f78129.png"
                  alt="SISTec Logo"
                  referrerPolicy="no-referrer"
                  className="h-9 sm:h-10 w-auto object-contain"
                />
              </div>
              <div className="min-w-0">
                <div className="font-black tracking-tight text-lg sm:text-xl text-white leading-none">
                  SISTec
                </div>
                <div className="text-[11px] sm:text-xs font-extrabold text-[#facc15] tracking-wide mt-0.5 truncate">
                  Digital Gate Pass
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              <SyncStatusBadge meta={syncMeta} variant="dark" />
              <div className="hidden md:inline-flex items-center gap-1.5 text-xs font-bold text-blue-100 bg-white/10 border border-white/15 px-3 py-1.5 rounded-full tabular-nums">
                <Clock className="w-3.5 h-3.5 text-[#facc15]" />
                <LiveClock />
              </div>

              <div className="hidden sm:inline-flex items-center gap-2 bg-white/10 border border-white/15 px-3 py-1.5 rounded-full text-xs font-bold text-white">
                <User className="w-3.5 h-3.5 text-blue-200" />
                <span className="max-w-[130px] truncate">{currentUser.displayName}</span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500 text-white">
                  STUDENT
                </span>
              </div>

              {notificationBell}

              <button
                type="button"
                onClick={onLogout}
                title="Sign out"
                className="min-h-[44px] inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs sm:text-sm font-bold text-white transition-colors"
              >
                <LogOut className="w-4 h-4" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            </div>
          </div>

          {/* Hero Welcome Greeting */}
          <div className="pb-2">
            <p className="text-sm sm:text-base font-bold text-blue-100/95">Welcome Back,</p>
            <h1 className="text-2xl sm:text-3xl font-black text-[#facc15] tracking-tight leading-tight mt-0.5">
              {effectiveStudentProfile.fullName}!
            </h1>
            <p className="text-xs sm:text-sm font-semibold text-blue-100/90 mt-1">
              Your Secure Campus Access Companion
            </p>
          </div>
        </div>
      </header>

      {/* ── Main Student Workspace ── */}
      <main className="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 -mt-8 relative z-10 pb-24 md:pb-10 space-y-5">
        {notificationBanner}
        {actionError && (
          <div className="p-3.5 bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 shadow-sm no-print">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{actionError}</span>
            </div>
            <button
              type="button"
              onClick={onDismissActionError}
              aria-label="Dismiss error"
              className="min-w-[44px] min-h-[44px] flex items-center justify-center text-rose-500 hover:text-rose-700"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Incomplete Profile Prompt Banner */}
        {!studentProfile && (
          <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl text-amber-900 text-xs sm:text-sm font-semibold flex items-center justify-between gap-3 shadow-sm">
            <span>
              Complete your student profile &amp; live camera photo before submitting a gate pass
              request.
            </span>
            <button
              type="button"
              onClick={onOpenSetupProfile}
              className="min-h-[44px] px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl font-extrabold whitespace-nowrap transition-colors"
            >
              Setup Now
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* LEFT / TOP COLUMN: Student Profile Card + Interactive Quick Stat Tiles */}
          <div className="lg:col-span-5 space-y-4 no-print">
            {/* Overlapping Identity Card */}
            <div className="bg-white rounded-3xl p-4 sm:p-5 shadow-lg shadow-blue-950/8 border border-blue-100">
              <div className="flex items-start gap-3.5">
                <div className="relative shrink-0">
                  <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full overflow-hidden border-[3px] border-[#1768eb] ring-4 ring-blue-50 bg-slate-100">
                    <StudentPhoto
                      photoVersionId={effectiveStudentProfile.photoVersionId}
                      legacyPhotoUrl={effectiveStudentProfile.photoUrl}
                      alt={effectiveStudentProfile.fullName}
                      className="w-full h-full"
                      imgClassName="w-full h-full object-cover"
                    />
                  </div>
                  <span
                    aria-hidden="true"
                    className="absolute -bottom-0.5 -right-0.5 w-6 h-6 rounded-full bg-emerald-500 border-2 border-white flex items-center justify-center text-white shadow-xs"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  </span>
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <h2 className="font-black text-[#0b235a] text-base sm:text-lg leading-tight truncate">
                      {effectiveStudentProfile.fullName}
                    </h2>
                    <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full shrink-0">
                      <Lock className="w-3 h-3" />
                      <span>Profile Locked</span>
                    </span>
                  </div>

                  <p className="text-xs sm:text-[13px] font-semibold text-slate-600 leading-snug">
                    {effectiveStudentProfile.branch} • {effectiveStudentProfile.batchName}
                  </p>

                  <p className="text-xs sm:text-[13px] font-bold text-[#1768eb] flex items-center gap-1.5 pt-0.5">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      TG: {effectiveStudentProfile.assignedTgName}
                    </span>
                  </p>

                  <p className="text-[11px] font-bold text-emerald-700 flex items-center gap-1 pt-0.5">
                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                    <span>
                      {currentUser.recoveryEmailVerified
                        ? 'Recovery Email Verified'
                        : 'Pending Verification'}
                    </span>
                  </p>
                </div>
              </div>
            </div>

            {/* 2 Interactive Summary Metric Cards (Matches Reference Side-by-Side Cards) */}
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <button
                type="button"
                onClick={() => onChangeStudentTab('ACTIVE_PASS')}
                className={`text-left rounded-2xl p-4 border transition-all active:scale-[0.98] min-h-[104px] flex flex-col justify-between ${
                  studentTab === 'ACTIVE_PASS'
                    ? 'bg-white border-[#1768eb] ring-2 ring-[#1768eb]/15 shadow-md'
                    : 'bg-white/95 border-slate-200 hover:border-blue-300 shadow-xs'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <span className="w-9 h-9 rounded-full bg-[#e8f0ff] text-[#1768eb] flex items-center justify-center shrink-0">
                    <DoorOpen className="w-4 h-4" />
                  </span>
                  <span className="text-xs sm:text-sm font-extrabold text-[#0b235a] leading-tight">
                    Active Gate Pass
                  </span>
                </div>
                <div className="mt-2">
                  <span className="text-2xl sm:text-3xl font-black text-[#0b235a] tabular-nums block leading-none">
                    {activeStudentPass ? 1 : 0}
                  </span>
                  <span className="text-[11px] sm:text-xs font-bold text-slate-600 mt-1 block">
                    {activeStudentPass ? 'Pass active now →' : 'No active passes'}
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => onChangeStudentTab('MY_REQUESTS')}
                className={`text-left rounded-2xl p-4 border transition-all active:scale-[0.98] min-h-[104px] flex flex-col justify-between ${
                  studentTab === 'MY_REQUESTS'
                    ? 'bg-white border-[#1768eb] ring-2 ring-[#1768eb]/15 shadow-md'
                    : 'bg-white/95 border-slate-200 hover:border-blue-300 shadow-xs'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <span className="w-9 h-9 rounded-full bg-[#e8f0ff] text-[#1768eb] flex items-center justify-center shrink-0">
                    <ClipboardList className="w-4 h-4" />
                  </span>
                  <span className="text-xs sm:text-sm font-extrabold text-[#0b235a] leading-tight">
                    Requests &amp; Timeline
                  </span>
                </div>
                <div className="mt-2">
                  <span className="text-2xl sm:text-3xl font-black text-[#0b235a] tabular-nums block leading-none">
                    {studentRequests.length}
                  </span>
                  <span className="text-[11px] sm:text-xs font-extrabold text-[#1768eb] mt-1 inline-flex items-center gap-1">
                    <span>View your requests</span>
                    <ArrowRight className="w-3 h-3" />
                  </span>
                </div>
              </button>
            </div>

            {/* Desktop Tab Switcher (Tablet & Desktop >= md; mobile uses fixed bottom bar) */}
            <div className="hidden md:flex bg-white p-1.5 rounded-2xl border border-slate-200 shadow-xs text-xs font-extrabold text-slate-600 gap-1">
              <button
                type="button"
                onClick={() => onChangeStudentTab('ACTIVE_PASS')}
                className={`flex-1 min-h-[44px] py-2 px-3 rounded-xl transition-all flex items-center justify-center gap-1.5 ${
                  studentTab === 'ACTIVE_PASS'
                    ? 'bg-[#0b235a] text-white shadow-sm'
                    : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                <Home className="w-4 h-4" />
                <span>Home</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeStudentTab('MY_REQUESTS')}
                className={`flex-1 min-h-[44px] py-2 px-3 rounded-xl transition-all flex items-center justify-center gap-1.5 tabular-nums ${
                  studentTab === 'MY_REQUESTS'
                    ? 'bg-[#0b235a] text-white shadow-sm'
                    : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                <FileText className="w-4 h-4" />
                <span>My Requests ({studentRequests.length})</span>
              </button>
              <button
                type="button"
                onClick={() => onChangeStudentTab('PROFILE')}
                className={`flex-1 min-h-[44px] py-2 px-3 rounded-xl transition-all flex items-center justify-center gap-1.5 ${
                  studentTab === 'PROFILE'
                    ? 'bg-[#0b235a] text-white shadow-sm'
                    : 'hover:bg-slate-100 text-slate-700'
                }`}
              >
                <User className="w-4 h-4" />
                <span>Profile</span>
              </button>
            </div>
          </div>

          {/* RIGHT / MAIN COLUMN: Gate Showcase / Active Pass / Interactive Timeline / Profile */}
          <div className="lg:col-span-7 space-y-5">
            {/* TAB 1: HOME / ACTIVE GATE PASS */}
            {studentTab === 'ACTIVE_PASS' && (
              <div className="space-y-4">
                {activeStudentPass ? (
                  <DigitalGatePassView pass={activeStudentPass} />
                ) : (
                  <div className="bg-gradient-to-b from-white via-[#f8fbff] to-[#eef5ff] rounded-3xl p-6 sm:p-8 border border-blue-100 shadow-sm text-center space-y-5">
                    {/* Circular SISTec Gate Image #2 Showcase */}
                    <div className="relative w-44 h-44 sm:w-52 sm:h-52 mx-auto">
                      <div
                        aria-hidden="true"
                        className="absolute inset-0 rounded-full bg-gradient-to-tr from-blue-200/60 via-white to-amber-200/40 blur-md scale-105"
                      />
                      <div className="relative w-full h-full rounded-full p-2 bg-white border-4 border-blue-100 shadow-xl shadow-blue-950/10 overflow-hidden">
                        <img
                          src="/assets/aistudio/image_88f4b19a.png"
                          alt="SISTec Main Gate"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover object-center rounded-full"
                        />
                      </div>
                      <span
                        aria-hidden="true"
                        className={`absolute bottom-2 right-2 w-12 h-12 rounded-full border-4 border-white shadow-lg flex items-center justify-center text-white ${
                          hasPendingRequest ? 'bg-amber-500' : 'bg-emerald-500'
                        }`}
                      >
                        {hasPendingRequest ? (
                          <Clock className="w-6 h-6" />
                        ) : (
                          <CheckCircle2 className="w-6 h-6" />
                        )}
                      </span>
                    </div>

                    {/* Interactive Status Box */}
                    {hasPendingRequest && latestStudentRequest ? (
                      <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 sm:p-5 text-left space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5">
                            <span className="w-8 h-8 rounded-full bg-amber-500 text-white flex items-center justify-center shrink-0">
                              <Clock className="w-4 h-4" />
                            </span>
                            <div>
                              <h3 className="font-black text-amber-950 text-sm sm:text-base">
                                Request {latestStudentRequest.gatePassNo} In Progress
                              </h3>
                              <p className="text-xs sm:text-sm font-semibold text-amber-800">
                                {latestStudentRequest.status === 'PENDING_TG'
                                  ? `Awaiting Teacher Guardian (${latestStudentRequest.tgName}) review`
                                  : 'TG approved — awaiting final HOD authorization'}
                              </p>
                            </div>
                          </div>
                        </div>

                        {/* Interactive 3-Step Approval Progress Strip */}
                        <div className="grid grid-cols-3 gap-2 pt-1 text-[11px] sm:text-xs font-extrabold">
                          <div className="bg-emerald-100 text-emerald-800 px-2.5 py-2 rounded-xl text-center">
                            1. Submitted
                          </div>
                          <div
                            className={`px-2.5 py-2 rounded-xl text-center ${
                              latestStudentRequest.status === 'PENDING_HOD'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-200/80 text-amber-950'
                            }`}
                          >
                            2. TG Review
                          </div>
                          <div
                            className={`px-2.5 py-2 rounded-xl text-center ${
                              latestStudentRequest.status === 'PENDING_HOD'
                                ? 'bg-blue-100 text-blue-900'
                                : 'bg-white/80 text-slate-500'
                            }`}
                          >
                            3. HOD Pass
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => onChangeStudentTab('MY_REQUESTS')}
                          className="w-full min-h-[44px] py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-2 transition-colors"
                        >
                          <span>Track Request Timeline</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="bg-[#e7f8ef] border border-[#b7ebc9] rounded-2xl p-4 sm:p-5 space-y-1.5">
                          <div className="inline-flex items-center justify-center gap-2">
                            <span className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center shrink-0">
                              <CheckCircle2 className="w-4 h-4" />
                            </span>
                            <h3 className="font-black text-base sm:text-lg text-[#0b235a]">
                              No Active Gate Pass
                            </h3>
                          </div>
                          <p className="text-xs sm:text-sm font-semibold text-slate-700 max-w-md mx-auto leading-relaxed">
                            You do not currently hold an approved active gate pass. Submit a
                            request to your Teacher Guardian to obtain digital authorization.
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={handleRequestAction}
                          className="w-full max-w-md mx-auto min-h-[54px] px-6 py-3.5 rounded-full bg-gradient-to-r from-[#062163] via-[#0d3a99] to-[#1768eb] hover:brightness-110 active:scale-[0.98] text-white text-sm sm:text-base font-extrabold shadow-lg shadow-blue-950/25 inline-flex items-center justify-center gap-2.5 transition-all"
                        >
                          <PlusCircle className="w-5 h-5" />
                          <span>CREATE GATE PASS REQUEST</span>
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* TAB 2: MY REQUESTS & INTERACTIVE TIMELINE */}
            {studentTab === 'MY_REQUESTS' && (
              <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-4 sm:p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base sm:text-lg font-black text-[#0b235a]">
                      Your Gate Pass Requests
                    </h3>
                    <p className="text-xs sm:text-sm font-medium text-slate-500">
                      Tap any request card to inspect its step-by-step approval trail.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleRequestAction}
                    className="min-h-[44px] px-4 py-2 bg-[#1768eb] hover:bg-[#1255c7] text-white rounded-xl text-xs sm:text-sm font-extrabold inline-flex items-center gap-1.5 shadow-sm transition-colors"
                  >
                    <PlusCircle className="w-4 h-4" />
                    <span>New Request</span>
                  </button>
                </div>

                {/* Interactive Filter Chips */}
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      { id: 'ALL', label: `All (${studentRequests.length})` },
                      { id: 'PENDING', label: `Pending (${pendingCount})` },
                      { id: 'APPROVED', label: `Active (${approvedCount})` },
                      { id: 'PAST', label: `Past (${pastCount})` },
                    ] as const
                  ).map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => setRequestFilter(chip.id)}
                      className={`min-h-[38px] px-3.5 py-1.5 rounded-full text-xs font-extrabold transition-all tabular-nums ${
                        requestFilter === chip.id
                          ? 'bg-[#0b235a] text-white shadow-xs'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>

                {filteredRequests.length === 0 ? (
                  <div className="p-8 bg-slate-50 rounded-2xl border border-slate-200 text-center text-xs sm:text-sm font-semibold text-slate-500 space-y-3">
                    <p>
                      {studentRequests.length === 0
                        ? 'No requests submitted yet.'
                        : 'No requests match the selected filter.'}
                    </p>
                    {studentRequests.length === 0 && !hasPendingRequest && (
                      <button
                        type="button"
                        onClick={handleRequestAction}
                        className="min-h-[44px] px-5 py-2.5 bg-[#0b235a] hover:bg-[#1768eb] text-white rounded-xl text-xs sm:text-sm font-extrabold inline-flex items-center gap-2 transition-colors"
                      >
                        <PlusCircle className="w-4 h-4" />
                        <span>Create Your First Request</span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredRequests.map((req) => {
                      const isExpanded = expandedReqId === req.id;
                      const isExpiredPass =
                        req.status === 'EXPIRED' || isPassLogicallyExpired(req, effectiveNowMs);
                      const isActivePass =
                        req.status === 'APPROVED_ACTIVE' && !isExpiredPass;
                      const effectiveStatusLabel = isExpiredPass
                        ? 'EXPIRED'
                        : req.status.replace('_', ' ');
                      const tgDone =
                        req.status === 'PENDING_HOD' ||
                        req.status === 'APPROVED_ACTIVE' ||
                        req.status === 'EXPIRED' ||
                        Boolean(req.tgDecidedAt);
                      const hodDone =
                        req.status === 'APPROVED_ACTIVE' ||
                        req.status === 'EXPIRED' ||
                        Boolean(req.hodDecidedAt);

                      return (
                        <div
                          key={req.id}
                          className="bg-[#f8faff] rounded-2xl border border-slate-200 hover:border-blue-300 transition-colors overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedReqId(isExpanded ? null : req.id)
                            }
                            className="w-full text-left p-4 flex items-start justify-between gap-3 min-h-[68px]"
                          >
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono font-extrabold text-[#1768eb] text-xs sm:text-sm">
                                  {req.gatePassNo}
                                </span>
                                <span
                                  className={`text-[10px] sm:text-[11px] px-2.5 py-0.5 rounded-full font-extrabold uppercase ${
                                    isActivePass
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : req.status === 'PENDING_TG'
                                      ? 'bg-amber-100 text-amber-800'
                                      : req.status === 'PENDING_HOD'
                                      ? 'bg-blue-100 text-blue-800'
                                      : isExpiredPass
                                      ? 'bg-slate-200 text-slate-700'
                                      : 'bg-rose-100 text-rose-800'
                                  }`}
                                >
                                  {effectiveStatusLabel}
                                </span>
                                {req.hodOverride === true && (
                                  <span className="inline-flex items-center px-2 py-0.5 rounded-md border border-amber-300 bg-amber-50 text-amber-900 text-[10px] sm:text-[11px] font-extrabold">
                                    HOD override (TG absent)
                                  </span>
                                )}
                              </div>
                              <p className="text-xs sm:text-sm text-slate-800 font-bold">
                                {req.reason}
                              </p>
                              <p className="text-[11px] sm:text-xs text-slate-500 font-semibold tabular-nums">
                                Submitted: {formatIST(req.createdAt)}
                              </p>
                            </div>

                            <span className="text-slate-400 shrink-0 mt-1">
                              {isExpanded ? (
                                <ChevronUp className="w-5 h-5" />
                              ) : (
                                <ChevronDown className="w-5 h-5" />
                              )}
                            </span>
                          </button>

                          {isExpanded && (
                            <div className="px-4 pb-4 pt-3 border-t border-slate-200/80 bg-white space-y-3 text-xs">
                              <div className="grid grid-cols-3 gap-2 font-extrabold text-[11px]">
                                <div className="p-2 rounded-xl bg-emerald-50 text-emerald-800 text-center">
                                  1. Submitted
                                </div>
                                <div
                                  className={`p-2 rounded-xl text-center ${
                                    req.hodOverride === true && !req.tgDecidedAt
                                      ? 'bg-amber-50 text-amber-900'
                                      : tgDone
                                      ? 'bg-emerald-50 text-emerald-800'
                                      : 'bg-amber-50 text-amber-800'
                                  }`}
                                >
                                  {req.hodOverride === true && !req.tgDecidedAt
                                    ? '2. TG Absent (Override)'
                                    : `2. TG ${tgDone ? 'Approved' : 'Pending'}`}
                                </div>
                                <div
                                  className={`p-2 rounded-xl text-center ${
                                    hodDone
                                      ? 'bg-emerald-50 text-emerald-800'
                                      : req.status === 'PENDING_HOD'
                                      ? 'bg-blue-50 text-blue-800'
                                      : 'bg-slate-100 text-slate-500'
                                  }`}
                                >
                                  3. HOD {hodDone ? 'Authorized' : 'Waiting'}
                                </div>
                              </div>

                              <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs font-semibold text-slate-600 tabular-nums">
                                <span>TG: {req.tgName}</span>
                                {req.hodOverride === true && !req.tgDecidedAt && (
                                  <span className="text-amber-800 font-bold">
                                    HOD override (TG absent)
                                  </span>
                                )}
                                {req.tgDecidedAt && (
                                  <span>TG Decision: {formatIST(req.tgDecidedAt)}</span>
                                )}
                                {req.hodDecidedAt && (
                                  <span>HOD Decision: {formatIST(req.hodDecidedAt)}</span>
                                )}
                                {isExpiredPass && req.expiresAt && (
                                  <span>Expired (IST): {formatIST(req.expiresAt)}</span>
                                )}
                              </div>

                              {isActivePass && (
                                <button
                                  type="button"
                                  onClick={() => onChangeStudentTab('ACTIVE_PASS')}
                                  className="min-h-[44px] w-full py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors"
                                >
                                  <span>Open Active Digital Gate Pass</span>
                                  <ArrowRight className="w-4 h-4" />
                                </button>
                              )}

                              {(req.status === 'REJECTED_TG' ||
                                req.status === 'REJECTED_HOD') && (
                                <div className="p-2.5 bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold rounded-xl">
                                  Rejection Reason:{' '}
                                  {req.tgRejectionReason ||
                                    req.hodRejectionReason ||
                                    'Declined'}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {hasMoreHistory && onLoadMoreHistory && (
                      <div className="pt-2 flex justify-center">
                        <button
                          type="button"
                          disabled={loadingMoreHistory}
                          onClick={onLoadMoreHistory}
                          className="min-h-[40px] px-4 py-2 rounded-xl border border-blue-300 bg-blue-50 hover:bg-blue-100 text-[#0b235a] text-xs font-extrabold disabled:opacity-50"
                        >
                          {loadingMoreHistory ? 'Loading Older Requests…' : 'Load Older Requests'}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: IMMUTABLE STUDENT PROFILE DETAILS */}
            {studentTab === 'PROFILE' && (
              <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-5">
                <div className="flex items-center justify-between border-b border-slate-100 pb-4">
                  <div>
                    <h3 className="text-base sm:text-lg font-black text-[#0b235a]">
                      Verified Student Identity
                    </h3>
                    <p className="text-xs sm:text-sm font-medium text-slate-500">
                      Verified and permanently locked institutional student identity
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-full">
                    <Lock className="w-3.5 h-3.5" />
                    <span>Profile Locked</span>
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs sm:text-sm">
                  <div className="p-3.5 rounded-2xl bg-[#f8faff] border border-slate-200/80">
                    <span className="text-[11px] font-extrabold uppercase text-slate-400 block">
                      Full Name
                    </span>
                    <span className="font-extrabold text-[#0b235a] mt-0.5 block">
                      {effectiveStudentProfile.fullName}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-[#f8faff] border border-slate-200/80">
                    <span className="text-[11px] font-extrabold uppercase text-slate-400 block">
                      Institutional Login ID
                    </span>
                    <span className="font-mono font-bold text-[#1768eb] mt-0.5 block break-all">
                      {effectiveStudentProfile.loginId}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-[#f8faff] border border-slate-200/80">
                    <span className="text-[11px] font-extrabold uppercase text-slate-400 block">
                      Branch &amp; Academic Batch
                    </span>
                    <span className="font-bold text-slate-800 mt-0.5 block">
                      {effectiveStudentProfile.branch} • {effectiveStudentProfile.batchName}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-[#f8faff] border border-slate-200/80">
                    <span className="text-[11px] font-extrabold uppercase text-slate-400 block">
                      Assigned Teacher Guardian
                    </span>
                    <span className="font-bold text-slate-800 mt-0.5 block">
                      {effectiveStudentProfile.assignedTgName}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-[#f8faff] border border-slate-200/80">
                    <span className="text-[11px] font-extrabold uppercase text-slate-400 block">
                      Student Contact
                    </span>
                    <span className="font-mono font-bold text-slate-800 mt-0.5 block">
                      {effectiveStudentProfile.contactNumber}
                    </span>
                  </div>
                  <div className="p-3.5 rounded-2xl bg-[#f8faff] border border-slate-200/80">
                    <span className="text-[11px] font-extrabold uppercase text-slate-400 block">
                      Parent Contact
                    </span>
                    <span className="font-mono font-bold text-slate-800 mt-0.5 block">
                      {effectiveStudentProfile.parentContact}
                    </span>
                  </div>
                  <div className="sm:col-span-2 p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200">
                    <span className="text-[11px] font-extrabold uppercase text-emerald-700 block">
                      Verified Personal Recovery Email
                    </span>
                    <span className="font-mono font-bold text-emerald-900 mt-0.5 block break-all">
                      {effectiveStudentProfile.recoveryEmail || 'Not linked'}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Subtle Bottom Campus Banner Accent (Scrollable, Non-Sticky) */}
        <div className="relative overflow-hidden rounded-3xl border border-blue-100 bg-white pt-5 pb-7 px-4 text-center no-print">
          <img
            src="/assets/aistudio/image_04a2def7.png"
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover object-bottom opacity-10 pointer-events-none"
          />
          <svg
            viewBox="0 0 1200 32"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="absolute bottom-0 inset-x-0 w-full h-4 pointer-events-none"
          >
            <path
              d="M0,12 Q420,30 1200,4 L1200,32 L0,32 Z"
              fill="#d9a426"
              opacity="0.92"
            />
            <path d="M0,20 Q480,32 1200,14 L1200,32 L0,32 Z" fill="#082468" />
          </svg>
          <p className="relative z-10 text-[11px] sm:text-xs font-extrabold tracking-[0.22em] text-[#0b235a]/80 uppercase">
            — Learn · Innovate · Excel —
          </p>
        </div>
      </main>

      {/* ── Fixed Mobile Bottom Navigation Bar (3 Real Destinations, < 15% Height Cap) ── */}
      <nav
        aria-label="Student portal navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 shadow-[0_-4px_20px_rgba(15,23,42,0.06)] no-print"
      >
        <div className="grid grid-cols-3 h-16 max-w-lg mx-auto">
          <button
            type="button"
            onClick={() => onChangeStudentTab('ACTIVE_PASS')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-extrabold transition-colors ${
              studentTab === 'ACTIVE_PASS'
                ? 'text-[#1768eb]'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Home className="w-5 h-5" />
            <span>Home</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeStudentTab('MY_REQUESTS')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-extrabold transition-colors relative ${
              studentTab === 'MY_REQUESTS'
                ? 'text-[#1768eb]'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <div className="relative">
              <FileText className="w-5 h-5" />
              {studentRequests.length > 0 && (
                <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#1768eb] text-white text-[10px] font-black flex items-center justify-center tabular-nums">
                  {studentRequests.length}
                </span>
              )}
            </div>
            <span>My Requests</span>
          </button>

          <button
            type="button"
            onClick={() => onChangeStudentTab('PROFILE')}
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[11px] font-extrabold transition-colors ${
              studentTab === 'PROFILE'
                ? 'text-[#1768eb]'
                : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <User className="w-5 h-5" />
            <span>Profile</span>
          </button>
        </div>
      </nav>
    </div>
  );
};
