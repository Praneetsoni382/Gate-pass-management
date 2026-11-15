import { useState, useEffect } from 'react';
import { 
  Clock, 
  CheckCircle2, 
  Users, 
  PlusCircle,
  FileSpreadsheet,
  Layers,
  Search,
  Filter,
  User,
  Smartphone,
  Laptop,
  GraduationCap,
  AlertTriangle
} from 'lucide-react';
import { formatIST, getRemainingSeconds } from './utils/date';
import { GatePassRequest, UserRole, UserAccount, AcademicBatch, TGProfile, AuditEvent } from './types';
import { authService } from './services/authService';
import { passService } from './services/passService';
import { batchService } from './services/batchService';
import { auditService } from './services/auditService';

import { DigitalGatePassView } from './components/pass/DigitalGatePassView';
import { CreateRequestModal } from './components/student/CreateRequestModal';
import { ExcelImportModal } from './components/hod/ExcelImportModal';
import { BatchManagementModal } from './components/hod/BatchManagementModal';
import { AuditLogsView } from './components/hod/AuditLogsView';
import { ProfileSetupModal } from './components/auth/ProfileSetupModal';

export default function App() {
  const [currentRole, setCurrentRole] = useState<UserRole>('STUDENT');
  const [currentUser, setCurrentUser] = useState<UserAccount>(() => authService.getCurrentUser() || authService.getAllUsers()[2]);
  
  // Data State
  const [requests, setRequests] = useState<GatePassRequest[]>(() => passService.getRequests());
  const [batches, setBatches] = useState<AcademicBatch[]>(() => batchService.getBatches());
  const [tgs, setTgs] = useState<TGProfile[]>(() => authService.getAllTGs());
  const [auditLogs, setAuditLogs] = useState<AuditEvent[]>(() => auditService.getAuditLogs());
  const [currentTime, setCurrentTime] = useState<string>(formatIST(Date.now()));

  // Modals
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isBatchOpen, setIsBatchOpen] = useState(false);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);

  // HOD View Filters
  const [hodTab, setHodTab] = useState<'QUEUE' | 'ALL_REQUESTS' | 'AUDIT' | 'SETTINGS'>('QUEUE');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  // TG Tab
  const [tgTab, setTgTab] = useState<'PENDING' | 'HISTORY' | 'STUDENTS'>('PENDING');

  // Student Tab
  const [studentTab, setStudentTab] = useState<'ACTIVE_PASS' | 'MY_REQUESTS' | 'PROFILE'>('ACTIVE_PASS');

  // Active pass for the current student
  const studentProfile = authService.getStudentProfile(currentUser.uid) || {
    uid: currentUser.uid,
    loginId: currentUser.loginId,
    fullName: currentUser.displayName,
    contactNumber: '9876543210',
    branch: 'Artificial Intelligence & Data Science',
    batchId: 'batch_2025_29',
    batchName: '2025 – 29',
    assignedTgUid: 'tg_1',
    assignedTgName: 'Prof. Rajesh Sharma',
    parentContact: '9876543210',
    photoUrl: '/assets/gatepass-reference.jpg',
    photoPath: 'students/student_1/profile_photo.jpg',
    recoveryEmail: 'student.personal@example.com',
    recoveryEmailVerified: true,
    profileCompletedAt: Date.now(),
    createdAt: Date.now()
  };

  const studentRequests = requests.filter(r => r.studentUid === currentUser.uid);
  const activeStudentPass = studentRequests.find(r => r.status === 'APPROVED_ACTIVE' && (!r.expiresAt || getRemainingSeconds(r.expiresAt) > 0));
  const latestStudentRequest = studentRequests[0];

  // Refresh clock every second
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(formatIST(Date.now()));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Periodic pass state checker (for 30-min auto-expiry)
  useEffect(() => {
    const interval = setInterval(() => {
      setRequests(passService.getRequests());
    }, 2000);
    return () => clearInterval(interval);
  }, []);

  const refreshData = () => {
    setRequests(passService.getRequests());
    setBatches(batchService.getBatches());
    setTgs(authService.getAllTGs());
    setAuditLogs(auditService.getAuditLogs());
  };

  // Switch Role
  const handleRoleSwitch = (role: UserRole) => {
    setCurrentRole(role);
    const allUsers = authService.getAllUsers();
    const userForRole = allUsers.find(u => u.role === role) || currentUser;
    setCurrentUser(userForRole);
    authService.setCurrentUser(userForRole);
  };

  // TG Actions
  const handleTgApprove = (reqId: string) => {
    passService.tgApprove(reqId, currentUser.uid, currentUser.displayName);
    refreshData();
  };

  const handleTgReject = (reqId: string) => {
    const reason = prompt('Please enter the reason for rejection:', 'Not permitted during instructional hours');
    if (reason !== null) {
      passService.tgReject(reqId, currentUser.uid, currentUser.displayName, reason);
      refreshData();
    }
  };

  // HOD Actions
  const handleHodApprove = (reqId: string) => {
    passService.hodApprove(reqId, currentUser.uid, currentUser.displayName);
    refreshData();
  };

  const handleHodReject = (reqId: string) => {
    const reason = prompt('Please enter the reason for rejection:', 'Departmental absence policy');
    if (reason !== null) {
      passService.hodReject(reqId, currentUser.uid, currentUser.displayName, reason);
      refreshData();
    }
  };

  // KPI calculations for HOD
  const totalStudents = authService.getAllUsers().filter(u => u.role === 'STUDENT').length;
  const totalTGs = tgs.length;
  const pendingTgCount = requests.filter(r => r.status === 'PENDING_TG').length;
  const pendingHodCount = requests.filter(r => r.status === 'PENDING_HOD').length;
  const approvedTodayCount = requests.filter(r => r.status === 'APPROVED_ACTIVE' || (r.hodDecision === 'APPROVED')).length;
  const rejectedCount = requests.filter(r => r.status === 'REJECTED_TG' || r.status === 'REJECTED_HOD').length;

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans selection:bg-blue-600 selection:text-white">
      {/* Top Main Navigation Header */}
      <header className="bg-slate-900 text-white border-b border-slate-800 shadow-md sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          {/* Logo & College Details */}
          <div className="flex items-center space-x-3">
            <img 
              src="/assets/sistec-logo.png" 
              alt="SISTec Logo" 
              className="h-10 w-auto bg-white p-0.5 rounded shadow"
              onError={(e) => { (e.target as HTMLElement).style.display = 'none'; }}
            />
            <div>
              <div className="font-extrabold tracking-tight text-base sm:text-lg text-white leading-tight flex items-center gap-1.5">
                <span>SISTec</span>
                <span className="text-yellow-400 font-semibold text-xs sm:text-sm">Digital Gate Pass</span>
              </div>
              <p className="text-[11px] text-slate-300 hidden sm:block">Sagar Institute of Science & Technology, Bhopal</p>
            </div>
          </div>

          {/* Role Switcher (Simulating Authenticated Role Views) */}
          <div className="flex items-center gap-1.5 bg-slate-800 p-1 rounded-xl border border-slate-700">
            <span className="text-[11px] text-slate-400 px-2 font-medium hidden sm:inline">Role View:</span>
            {(['STUDENT', 'TG', 'HOD'] as UserRole[]).map(role => (
              <button
                key={role}
                onClick={() => handleRoleSwitch(role)}
                className={`text-xs px-3 py-1 rounded-lg font-bold transition-all flex items-center gap-1.5 ${
                  currentRole === role
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-300 hover:text-white hover:bg-slate-700'
                }`}
              >
                {role === 'STUDENT' && <Smartphone className="w-3.5 h-3.5" />}
                {role === 'TG' && <Users className="w-3.5 h-3.5" />}
                {role === 'HOD' && <Laptop className="w-3.5 h-3.5" />}
                <span>{role}</span>
              </button>
            ))}
          </div>

          {/* Current IST Timestamp & User Pill */}
          <div className="flex items-center gap-3">
            <div className="hidden lg:flex items-center text-xs text-slate-300 bg-slate-800/80 px-3 py-1.5 rounded-lg border border-slate-700">
              <Clock className="w-3.5 h-3.5 mr-1.5 text-yellow-400" />
              <span>IST: {currentTime}</span>
            </div>

            <div className="flex items-center gap-2 bg-slate-800 px-3 py-1 rounded-xl border border-slate-700 text-xs">
              <User className="w-3.5 h-3.5 text-slate-300" />
              <span className="font-medium text-slate-200">{currentUser.displayName}</span>
            </div>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 pb-20 sm:pb-8">
        
        {/* ========================================================= */}
        {/* STUDENT PORTAL (MOBILE-FIRST)                             */}
        {/* ========================================================= */}
        {currentRole === 'STUDENT' && (
          <div className="max-w-xl mx-auto space-y-5">
            {/* Student Profile Overview Card */}
            <div className="bg-white p-4 rounded-2xl shadow-sm border border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-12 h-14 bg-slate-100 rounded-lg border border-slate-300 overflow-hidden flex-shrink-0">
                  <img src={studentProfile.photoUrl} alt="Student" className="w-full h-full object-cover" />
                </div>
                <div>
                  <h2 className="font-bold text-slate-900 text-base">{studentProfile.fullName}</h2>
                  <p className="text-xs text-slate-500">{studentProfile.branch} • {studentProfile.batchName}</p>
                  <p className="text-[11px] text-blue-700 font-medium mt-0.5">TG: {studentProfile.assignedTgName}</p>
                </div>
              </div>

              <button
                onClick={() => setIsProfileModalOpen(true)}
                className="text-xs text-slate-500 hover:text-blue-600 font-semibold px-2 py-1 rounded-lg border border-slate-200"
              >
                Edit
              </button>
            </div>

            {/* Navigation Tabs for Student */}
            <div className="flex bg-slate-200/80 p-1 rounded-xl text-xs font-bold text-slate-600">
              <button
                onClick={() => setStudentTab('ACTIVE_PASS')}
                className={`flex-1 py-2 rounded-lg transition-all ${
                  studentTab === 'ACTIVE_PASS' ? 'bg-white text-blue-700 shadow-sm' : 'hover:text-slate-900'
                }`}
              >
                Active Gate Pass
              </button>
              <button
                onClick={() => setStudentTab('MY_REQUESTS')}
                className={`flex-1 py-2 rounded-lg transition-all ${
                  studentTab === 'MY_REQUESTS' ? 'bg-white text-blue-700 shadow-sm' : 'hover:text-slate-900'
                }`}
              >
                Requests & Timeline ({studentRequests.length})
              </button>
            </div>

            {/* TAB: ACTIVE PASS VIEW */}
            {studentTab === 'ACTIVE_PASS' && (
              <div className="space-y-4">
                {activeStudentPass ? (
                  <DigitalGatePassView pass={activeStudentPass} />
                ) : (
                  <div className="bg-white rounded-2xl p-8 border border-slate-200 shadow-sm text-center space-y-4">
                    <div className="w-16 h-16 rounded-full bg-blue-50 text-blue-600 mx-auto flex items-center justify-center">
                      <GraduationCap className="w-8 h-8" />
                    </div>
                    <div>
                      <h3 className="font-bold text-lg text-slate-900">No Active Gate Pass</h3>
                      <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                        You do not currently hold an approved active gate pass. Submit a request to your Teacher Guardian to obtain digital authorization.
                      </p>
                    </div>

                    {/* Pending Request Notification if one is in flight */}
                    {latestStudentRequest && (latestStudentRequest.status === 'PENDING_TG' || latestStudentRequest.status === 'PENDING_HOD') ? (
                      <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-amber-800 text-xs flex items-center justify-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600" />
                        <span>Request <strong>{latestStudentRequest.gatePassNo}</strong> is currently {latestStudentRequest.status.replace('_', ' ')}.</span>
                      </div>
                    ) : (
                      <button
                        onClick={() => setIsCreateOpen(true)}
                        className="inline-flex items-center gap-2 px-6 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-bold shadow-md transition-all"
                      >
                        <PlusCircle className="w-4 h-4" />
                        <span>CREATE GATE PASS REQUEST</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* TAB: REQUESTS & TIMELINE */}
            {studentTab === 'MY_REQUESTS' && (
              <div className="space-y-3">
                <div className="flex justify-between items-center px-1">
                  <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">Your Gate Pass Requests</h3>
                  <button
                    onClick={() => setIsCreateOpen(true)}
                    className="text-xs font-bold text-blue-600 hover:text-blue-700 flex items-center gap-1"
                  >
                    <PlusCircle className="w-3.5 h-3.5" />
                    <span>New Request</span>
                  </button>
                </div>

                {studentRequests.length === 0 ? (
                  <div className="p-8 bg-white rounded-2xl border border-slate-200 text-center text-xs text-slate-400">
                    No requests submitted yet.
                  </div>
                ) : (
                  studentRequests.map((req) => (
                    <div key={req.id} className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm space-y-2">
                      <div className="flex justify-between items-start">
                        <div>
                          <span className="font-mono font-bold text-slate-900 text-xs">{req.gatePassNo}</span>
                          <p className="text-xs text-slate-600 font-medium mt-0.5">Reason: {req.reason}</p>
                        </div>
                        <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold uppercase ${
                          req.status === 'APPROVED_ACTIVE' ? 'bg-emerald-100 text-emerald-800' :
                          req.status === 'PENDING_TG' ? 'bg-amber-100 text-amber-800' :
                          req.status === 'PENDING_HOD' ? 'bg-blue-100 text-blue-800' :
                          req.status === 'EXPIRED' ? 'bg-slate-200 text-slate-700' :
                          'bg-rose-100 text-rose-800'
                        }`}>
                          {req.status.replace('_', ' ')}
                        </span>
                      </div>

                      {/* Timeline row */}
                      <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
                        <span>Submitted: {formatIST(req.createdAt)}</span>
                        {req.tgDecidedAt && <span>TG Decision: {formatIST(req.tgDecidedAt)}</span>}
                        {req.hodDecidedAt && <span>HOD Decision: {formatIST(req.hodDecidedAt)}</span>}
                      </div>

                      {/* Rejection notice */}
                      {(req.status === 'REJECTED_TG' || req.status === 'REJECTED_HOD') && (
                        <div className="p-2 bg-rose-50 text-rose-700 text-xs rounded-lg mt-1">
                          Rejection Reason: {req.tgRejectionReason || req.hodRejectionReason || 'Declined'}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {/* ========================================================= */}
        {/* TEACHER GUARDIAN PORTAL (MOBILE-FIRST)                    */}
        {/* ========================================================= */}
        {currentRole === 'TG' && (
          <div className="max-w-xl mx-auto space-y-5">
            {/* TG Profile Card */}
            <div className="bg-white p-4 rounded-2xl shadow-sm border border-slate-200">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 bg-blue-100 rounded-xl text-blue-700 flex items-center justify-center font-bold text-lg">
                  {currentUser.displayName.charAt(0)}
                </div>
                <div>
                  <h2 className="font-bold text-slate-900 text-base">{currentUser.displayName}</h2>
                  <p className="text-xs text-slate-500">Teacher Guardian • SISTec First Year Department</p>
                  <p className="text-[11px] text-blue-700 font-mono mt-0.5">{currentUser.loginId}</p>
                </div>
              </div>
            </div>

            {/* TG Navigation Tabs */}
            <div className="flex bg-slate-200/80 p-1 rounded-xl text-xs font-bold text-slate-600">
              <button
                onClick={() => setTgTab('PENDING')}
                className={`flex-1 py-2 rounded-lg transition-all ${
                  tgTab === 'PENDING' ? 'bg-white text-blue-700 shadow-sm' : 'hover:text-slate-900'
                }`}
              >
                Pending Verification ({requests.filter(r => r.status === 'PENDING_TG').length})
              </button>
              <button
                onClick={() => setTgTab('HISTORY')}
                className={`flex-1 py-2 rounded-lg transition-all ${
                  tgTab === 'HISTORY' ? 'bg-white text-blue-700 shadow-sm' : 'hover:text-slate-900'
                }`}
              >
                Decision History
              </button>
            </div>

            {/* Pending Requests Queue */}
            {tgTab === 'PENDING' && (
              <div className="space-y-4">
                {requests.filter(r => r.status === 'PENDING_TG').length === 0 ? (
                  <div className="bg-white rounded-2xl p-8 border border-slate-200 text-center text-xs text-slate-400 space-y-2">
                    <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto" />
                    <p className="font-semibold text-slate-700">All pending requests are resolved!</p>
                    <p>New student submissions assigned to you will appear here in real-time.</p>
                  </div>
                ) : (
                  requests
                    .filter(r => r.status === 'PENDING_TG')
                    .map((req) => (
                      <div key={req.id} className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm space-y-4">
                        <div className="flex items-start gap-4">
                          <div className="w-16 h-20 bg-slate-100 rounded-xl border border-slate-300 overflow-hidden flex-shrink-0">
                            <img src={req.photoUrl} alt="Student" className="w-full h-full object-cover" />
                          </div>

                          <div className="flex-1 text-xs space-y-1">
                            <div className="flex justify-between items-start">
                              <h4 className="font-bold text-slate-900 text-sm">{req.studentName}</h4>
                              <span className="font-mono text-[11px] text-slate-400">{req.gatePassNo}</span>
                            </div>
                            <p className="text-slate-600">{req.branch} • {req.academicBatch}</p>
                            <p className="text-slate-500">Parent Contact: <span className="font-mono">{req.parentContact}</span></p>
                            <div className="pt-1">
                              <span className="text-slate-400">Reason: </span>
                              <strong className="text-indigo-900">{req.reason}</strong>
                            </div>
                            <div className="text-[10px] text-slate-400 pt-1">
                              Submitted: {formatIST(req.createdAt)}
                            </div>
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="pt-2 border-t border-slate-100 grid grid-cols-2 gap-3">
                          <button
                            onClick={() => handleTgReject(req.id)}
                            className="py-2.5 px-3 border border-rose-300 text-rose-700 hover:bg-rose-50 rounded-xl text-xs font-bold transition-all text-center"
                          >
                            Reject Request
                          </button>
                          <button
                            onClick={() => handleTgApprove(req.id)}
                            className="py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow transition-all text-center"
                          >
                            Approve to HOD
                          </button>
                        </div>
                      </div>
                    ))
                )}
              </div>
            )}

            {/* Decision History */}
            {tgTab === 'HISTORY' && (
              <div className="space-y-3">
                {requests.filter(r => r.tgDecidedAt).length === 0 ? (
                  <div className="p-6 bg-white rounded-2xl border border-slate-200 text-center text-xs text-slate-400">
                    No past decisions recorded yet.
                  </div>
                ) : (
                  requests.filter(r => r.tgDecidedAt).map(req => (
                    <div key={req.id} className="bg-white p-4 rounded-xl border border-slate-200 text-xs space-y-1">
                      <div className="flex justify-between">
                        <span className="font-bold text-slate-800">{req.studentName} ({req.gatePassNo})</span>
                        <span className={`px-2 py-0.5 rounded-full font-bold text-[10px] ${
                          req.tgDecision === 'APPROVED' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                        }`}>
                          {req.tgDecision}
                        </span>
                      </div>
                      <p className="text-slate-500">Reason: {req.reason}</p>
                      <p className="text-[11px] text-slate-400">Decided on: {formatIST(req.tgDecidedAt)}</p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {/* ========================================================= */}
        {/* HEAD OF DEPARTMENT (HOD) PORTAL (DESKTOP-FIRST 1440px)    */}
        {/* ========================================================= */}
        {currentRole === 'HOD' && (
          <div className="space-y-6">
            {/* HOD Top KPI Cards Row */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">Students</span>
                <span className="text-2xl font-black text-slate-900 mt-1 block">{totalStudents}</span>
                <span className="text-[10px] text-slate-500">Enrolled roster</span>
              </div>
              <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider block">TGs</span>
                <span className="text-2xl font-black text-slate-900 mt-1 block">{totalTGs}</span>
                <span className="text-[10px] text-slate-500">Guardians active</span>
              </div>
              <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-[11px] font-bold text-amber-600 uppercase tracking-wider block">Pending TG</span>
                <span className="text-2xl font-black text-amber-600 mt-1 block">{pendingTgCount}</span>
                <span className="text-[10px] text-slate-500">With Guardians</span>
              </div>
              <div className="bg-white p-4 rounded-2xl border border-blue-200 bg-blue-50/40 shadow-sm">
                <span className="text-[11px] font-bold text-blue-700 uppercase tracking-wider block">HOD Queue</span>
                <span className="text-2xl font-black text-blue-700 mt-1 block">{pendingHodCount}</span>
                <span className="text-[10px] text-blue-600 font-semibold">Requires Final Action</span>
              </div>
              <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-[11px] font-bold text-emerald-600 uppercase tracking-wider block">Approved</span>
                <span className="text-2xl font-black text-emerald-600 mt-1 block">{approvedTodayCount}</span>
                <span className="text-[10px] text-slate-500">Authorized passes</span>
              </div>
              <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-[11px] font-bold text-rose-600 uppercase tracking-wider block">Rejected</span>
                <span className="text-2xl font-black text-rose-600 mt-1 block">{rejectedCount}</span>
                <span className="text-[10px] text-slate-500">Declined requests</span>
              </div>
            </div>

            {/* Action Bar (Batch Management & Excel Import) */}
            <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-2xl border border-slate-200 shadow-sm">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setHodTab('QUEUE')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                    hodTab === 'QUEUE' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Final Approval Queue ({pendingHodCount})
                </button>
                <button
                  onClick={() => setHodTab('ALL_REQUESTS')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                    hodTab === 'ALL_REQUESTS' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  All Requests ({requests.length})
                </button>
                <button
                  onClick={() => setHodTab('AUDIT')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                    hodTab === 'AUDIT' ? 'bg-blue-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Audit Trail
                </button>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => setIsBatchOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-semibold shadow-sm transition-all"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>Batches ({batches.length})</span>
                </button>

                <button
                  onClick={() => setIsImportOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold shadow-sm transition-all"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Excel Import & Credentials</span>
                </button>
              </div>
            </div>

            {/* TAB: FINAL APPROVAL QUEUE */}
            {hodTab === 'QUEUE' && (
              <div className="space-y-4">
                {requests.filter(r => r.status === 'PENDING_HOD').length === 0 ? (
                  <div className="bg-white rounded-2xl p-12 border border-slate-200 text-center text-xs text-slate-400 space-y-2">
                    <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                    <p className="font-bold text-base text-slate-800">Final Approval Queue is Clear!</p>
                    <p>All Teacher Guardian-approved gate passes have been processed.</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {requests
                      .filter(r => r.status === 'PENDING_HOD')
                      .map((req) => (
                        <div key={req.id} className="bg-white rounded-2xl p-5 border-2 border-blue-200 shadow-sm flex flex-col justify-between space-y-4">
                          <div className="space-y-3">
                            <div className="flex items-start gap-3">
                              <div className="w-16 h-20 bg-slate-100 rounded-xl border border-slate-300 overflow-hidden flex-shrink-0">
                                <img src={req.photoUrl} alt="Student" className="w-full h-full object-cover" />
                              </div>

                              <div className="text-xs space-y-1">
                                <span className="font-mono text-[10px] text-blue-700 font-bold">{req.gatePassNo}</span>
                                <h4 className="font-bold text-slate-900 text-sm leading-tight">{req.studentName}</h4>
                                <p className="text-slate-600">{req.branch}</p>
                                <p className="text-slate-500 font-mono text-[11px]">Batch: {req.academicBatch}</p>
                              </div>
                            </div>

                            <div className="p-3 bg-slate-50 border border-slate-100 rounded-xl text-xs space-y-1.5">
                              <div>
                                <span className="text-slate-400 block text-[10px] uppercase font-bold">Reason for Leaving:</span>
                                <span className="text-slate-800 font-semibold">{req.reason}</span>
                              </div>
                              <div className="pt-1 border-t border-slate-200 flex justify-between text-[11px] text-slate-500">
                                <span>TG: {req.tgName}</span>
                                <span className="text-emerald-700 font-bold">Approved</span>
                              </div>
                            </div>
                          </div>

                          <div className="pt-2 border-t border-slate-100 grid grid-cols-2 gap-2">
                            <button
                              onClick={() => handleHodReject(req.id)}
                              className="py-2 px-3 border border-rose-300 text-rose-700 hover:bg-rose-50 rounded-xl text-xs font-bold transition-all text-center"
                            >
                              Reject
                            </button>
                            <button
                              onClick={() => handleHodApprove(req.id)}
                              className="py-2 px-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow transition-all text-center"
                            >
                              Final Approve (30m)
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}

            {/* TAB: ALL REQUESTS TABLE */}
            {hodTab === 'ALL_REQUESTS' && (
              <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="relative flex-1 min-w-[200px] max-w-sm">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search by student name or pass #..."
                      className="w-full text-xs pl-9 pr-3 py-2 border border-slate-300 rounded-xl outline-none focus:ring-1 focus:ring-blue-500"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <Filter className="w-3.5 h-3.5 text-slate-400" />
                    <select
                      value={statusFilter}
                      onChange={(e) => setStatusFilter(e.target.value)}
                      className="text-xs p-2 border border-slate-300 rounded-xl bg-white font-medium outline-none"
                    >
                      <option value="ALL">All Statuses</option>
                      <option value="PENDING_TG">Pending TG</option>
                      <option value="PENDING_HOD">Pending HOD</option>
                      <option value="APPROVED_ACTIVE">Active Pass</option>
                      <option value="EXPIRED">Expired</option>
                      <option value="REJECTED_TG">Rejected by TG</option>
                      <option value="REJECTED_HOD">Rejected by HOD</option>
                    </select>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-500 font-bold uppercase tracking-wider border-b border-slate-200">
                      <tr>
                        <th className="p-3.5">Pass No.</th>
                        <th className="p-3.5">Student</th>
                        <th className="p-3.5">Branch / Batch</th>
                        <th className="p-3.5">Reason</th>
                        <th className="p-3.5">TG Status</th>
                        <th className="p-3.5">Status</th>
                        <th className="p-3.5">Created (IST)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                      {requests
                        .filter(r => {
                          const matchesSearch = r.studentName.toLowerCase().includes(searchQuery.toLowerCase()) || r.gatePassNo.toLowerCase().includes(searchQuery.toLowerCase());
                          const matchesStatus = statusFilter === 'ALL' || r.status === statusFilter;
                          return matchesSearch && matchesStatus;
                        })
                        .map((req) => (
                          <tr key={req.id} className="hover:bg-slate-50/80">
                            <td className="p-3.5 font-mono font-bold text-blue-700">{req.gatePassNo}</td>
                            <td className="p-3.5 font-bold text-slate-900">{req.studentName}</td>
                            <td className="p-3.5 text-slate-600">{req.branch} • {req.academicBatch}</td>
                            <td className="p-3.5 text-slate-600 max-w-xs truncate">{req.reason}</td>
                            <td className="p-3.5 text-slate-500">{req.tgDecision || 'Pending'}</td>
                            <td className="p-3.5">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                req.status === 'APPROVED_ACTIVE' ? 'bg-emerald-100 text-emerald-800' :
                                req.status === 'PENDING_TG' ? 'bg-amber-100 text-amber-800' :
                                req.status === 'PENDING_HOD' ? 'bg-blue-100 text-blue-800' :
                                req.status === 'EXPIRED' ? 'bg-slate-200 text-slate-700' :
                                'bg-rose-100 text-rose-800'
                              }`}>
                                {req.status.replace('_', ' ')}
                              </span>
                            </td>
                            <td className="p-3.5 font-mono text-slate-400">{formatIST(req.createdAt)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB: AUDIT LOGS */}
            {hodTab === 'AUDIT' && (
              <AuditLogsView logs={auditLogs} />
            )}
          </div>
        )}
      </main>

      {/* MODALS */}
      <CreateRequestModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        studentProfile={studentProfile}
        onRequestCreated={() => refreshData()}
      />

      <ExcelImportModal
        isOpen={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        batches={batches}
        onImportComplete={() => refreshData()}
      />

      <BatchManagementModal
        isOpen={isBatchOpen}
        onClose={() => setIsBatchOpen(false)}
        batches={batches}
        hodUid={currentUser.uid}
        hodName={currentUser.displayName}
        onBatchUpdated={() => refreshData()}
      />

      <ProfileSetupModal
        isOpen={isProfileModalOpen}
        currentUser={currentUser}
        batches={batches}
        tgs={tgs}
        onComplete={() => {
          setIsProfileModalOpen(false);
          refreshData();
        }}
      />
    </div>
  );
}
