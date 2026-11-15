import React, { useState, useEffect } from 'react';
import { 
  ShieldCheck, 
  Clock, 
  CheckCircle2, 
  Calendar, 
  GraduationCap, 
  Users, 
  FileText, 
  Check, 
  AlertCircle,
  PlusCircle,
  Eye,
  LogOut,
  Sparkles
} from 'lucide-react';
import { formatIST, formatTimeOnlyIST, formatCountdown, getRemainingSeconds } from './utils/date';
import { GatePassRequest, UserRole } from './types';

// Mock baseline sample data matching the approved reference pass for visual validation
const INITIAL_PASS: GatePassRequest = {
  id: 'GP2025-29876',
  gatePassNo: 'GP2025-29876',
  studentUid: 'std_demo_1',
  studentName: 'ABC SHARMA',
  studentLoginId: 'abc+527@sistec.com',
  branch: 'Artificial Intelligence & Data Science',
  academicBatch: '2025 – 29',
  parentContact: '9876543210',
  photoUrl: '/assets/gatepass-reference.jpg', // Will render the sample student face or default
  reason: 'Personal Work',
  status: 'APPROVED_ACTIVE',
  createdAt: Date.now() - 15 * 60 * 1000, // 15 mins ago
  updatedAt: Date.now() - 5 * 60 * 1000,
  tgUid: 'tg_demo_1',
  tgName: 'Prof. Rajesh Sharma',
  tgDecision: 'APPROVED',
  tgDecidedAt: Date.now() - 7 * 60 * 1000,
  hodUid: 'hod_demo_1',
  hodName: 'Dr. Vivek Sharma',
  hodDecision: 'APPROVED',
  hodDecidedAt: Date.now() - 5 * 60 * 1000,
  passActivatedAt: Date.now() - 5 * 60 * 1000,
  expiresAt: Date.now() + 25 * 60 * 1000, // 25 mins remaining
};

export default function App() {
  const [currentRole, setCurrentRole] = useState<UserRole>('STUDENT');
  const [activePass, setActivePass] = useState<GatePassRequest>(INITIAL_PASS);
  const [remainingSec, setRemainingSec] = useState<number>(() => getRemainingSeconds(activePass.expiresAt));
  const [currentTime, setCurrentTime] = useState<string>(formatIST(Date.now()));

  // Keep IST clock updated every second
  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(formatIST(Date.now()));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Update reverse countdown timer
  useEffect(() => {
    const timer = setInterval(() => {
      if (activePass.expiresAt) {
        const sec = getRemainingSeconds(activePass.expiresAt);
        setRemainingSec(sec);
        if (sec <= 0 && activePass.status === 'APPROVED_ACTIVE') {
          setActivePass(prev => ({ ...prev, status: 'EXPIRED' }));
        }
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activePass.expiresAt, activePass.status]);

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans">
      {/* Top Header */}
      <header className="bg-slate-900 text-white border-b border-slate-800 shadow-sm sticky top-0 z-50">
        <div className="max-w-6xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <img 
              src="/assets/sistec-logo.png" 
              alt="SISTec Logo" 
              className="h-10 w-auto bg-white p-0.5 rounded shadow-sm"
              onError={(e) => { (e.target as HTMLElement).style.display = 'none'; }}
            />
            <div>
              <div className="font-bold tracking-tight text-lg text-white leading-tight">
                SISTec <span className="text-yellow-400 font-semibold text-sm">Gate Pass</span>
              </div>
              <p className="text-xs text-slate-300">Sagar Institute of Science & Technology, Bhopal</p>
            </div>
          </div>

          {/* Role switcher for development validation */}
          <div className="flex items-center gap-2 bg-slate-800 p-1 rounded-lg border border-slate-700">
            <span className="text-xs text-slate-400 px-2 font-medium">Portal:</span>
            {(['STUDENT', 'TG', 'HOD'] as UserRole[]).map(role => (
              <button
                key={role}
                onClick={() => setCurrentRole(role)}
                className={`text-xs px-2.5 py-1 rounded font-medium transition-all ${
                  currentRole === role
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-300 hover:text-white hover:bg-slate-700'
                }`}
              >
                {role}
              </button>
            ))}
          </div>

          <div className="flex items-center text-xs text-slate-300 bg-slate-800/80 px-3 py-1.5 rounded border border-slate-700">
            <Clock className="w-3.5 h-3.5 mr-1.5 text-yellow-400" />
            <span>IST: {currentTime}</span>
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6">
        {/* Role Banner / Context */}
        <div className="mb-6 flex flex-col sm:flex-row sm:items-center justify-between bg-white p-4 rounded-xl shadow-sm border border-slate-200 gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider bg-blue-100 text-blue-800">
                {currentRole} VIEW
              </span>
              <span className="text-xs text-slate-500">
                Firebase Project: <code className="bg-slate-100 px-1 py-0.5 rounded text-slate-700 font-mono">sistec-gatepass-9481</code>
              </span>
            </div>
            <h1 className="text-xl font-bold text-slate-900 mt-1">
              {currentRole === 'STUDENT' && 'Student Gate Pass Portal'}
              {currentRole === 'TG' && 'Teacher Guardian Verification Dashboard'}
              {currentRole === 'HOD' && 'Head of Department Administrative Portal'}
            </h1>
          </div>

          {currentRole === 'STUDENT' && (
            <button className="inline-flex items-center gap-2 bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg font-medium text-sm shadow-sm transition-all">
              <PlusCircle className="w-4 h-4" />
              <span>Create Request</span>
            </button>
          )}
        </div>

        {/* Digital Gate Pass Card - High Fidelity Visual Representation based on SISTec Reference */}
        <div className="max-w-xl mx-auto bg-white rounded-2xl shadow-xl border border-slate-200 overflow-hidden">
          {/* Institution Header */}
          <div className="relative bg-gradient-to-r from-blue-900 via-indigo-900 to-blue-950 text-white p-5">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <img 
                  src="/assets/sistec-logo.png" 
                  alt="SISTec Shield" 
                  className="h-16 w-auto bg-white rounded-lg p-1 shadow-md"
                />
                <div>
                  <h2 className="text-2xl font-black tracking-tight leading-none text-white">SISTec</h2>
                  <p className="text-xs font-semibold tracking-wider uppercase text-yellow-400 mt-1">
                    Sagar Institute of Science and Technology
                  </p>
                  <p className="text-[11px] text-slate-300">Bhopal, Madhya Pradesh</p>
                </div>
              </div>
            </div>

            {/* Document Title Banner */}
            <div className="mt-4 bg-blue-950/90 border-t border-b border-blue-400/30 py-1.5 text-center -mx-5">
              <span className="text-sm font-extrabold tracking-widest uppercase text-white drop-shadow">
                DIGITAL GATE PASS
              </span>
            </div>
          </div>

          {/* Pass Body */}
          <div className="p-6 space-y-6">
            {/* Student Identification Section */}
            <div className="flex flex-col sm:flex-row gap-5 items-start">
              {/* Photo Box */}
              <div className="w-32 h-40 bg-slate-100 rounded-xl border-2 border-slate-300 shadow-sm overflow-hidden flex-shrink-0 flex items-center justify-center relative">
                <img 
                  src="/assets/gatepass-reference.jpg" 
                  alt="Student Photo" 
                  className="w-full h-full object-cover object-top"
                  onError={(e) => {
                    // Fallback avatar icon if image asset is loading
                    (e.target as HTMLElement).style.display = 'none';
                  }}
                />
                <div className="absolute bottom-1 bg-black/60 text-white text-[10px] px-2 py-0.5 rounded-full font-mono">
                  LIVE PHOTO
                </div>
              </div>

              {/* Student Details Grid */}
              <div className="flex-1 space-y-1.5 text-sm">
                <div className="flex justify-between border-b border-slate-100 pb-1">
                  <span className="text-slate-500 font-medium">Gate Pass No.</span>
                  <span className="font-bold text-slate-900 font-mono">: {activePass.gatePassNo}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-1">
                  <span className="text-slate-500 font-medium">Student Name</span>
                  <span className="font-bold text-slate-900">: {activePass.studentName}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-1">
                  <span className="text-slate-500 font-medium">Branch</span>
                  <span className="font-semibold text-slate-800 text-right">: {activePass.branch}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-1">
                  <span className="text-slate-500 font-medium">Academic Batch</span>
                  <span className="font-semibold text-slate-800">: {activePass.academicBatch}</span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-1">
                  <span className="text-slate-500 font-medium">Parent Contact</span>
                  <span className="font-mono text-slate-800">: {activePass.parentContact}</span>
                </div>
                <div className="flex justify-between pb-1">
                  <span className="text-slate-500 font-medium">Reason</span>
                  <span className="font-semibold text-indigo-700">: {activePass.reason}</span>
                </div>
              </div>
            </div>

            {/* Approval Badges Row */}
            <div className="grid grid-cols-2 gap-3">
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between">
                <div>
                  <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-blue-600" />
                    <span>TG Approved</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {formatIST(activePass.tgDecidedAt)}
                  </div>
                </div>
                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between">
                <div>
                  <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-indigo-600" />
                    <span>HOD Approved</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {formatIST(activePass.hodDecidedAt)}
                  </div>
                </div>
                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
              </div>
            </div>

            {/* ACTIVE PASS Green Container with Live Countdown */}
            {activePass.status === 'APPROVED_ACTIVE' && (
              <div className="bg-emerald-50/70 border-2 border-emerald-500 rounded-2xl p-5 relative overflow-hidden shadow-sm">
                <div className="text-center font-black text-emerald-800 tracking-wider text-base uppercase mb-3">
                  ACTIVE PASS
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                  {/* Circular Timer Display */}
                  <div className="flex flex-col items-center justify-center p-3 bg-white rounded-xl border border-emerald-200 shadow-sm">
                    <div className="relative flex items-center justify-center">
                      <div className="text-3xl font-extrabold font-mono text-emerald-700 tracking-tight">
                        {formatCountdown(remainingSec)}
                      </div>
                    </div>
                    <span className="text-[11px] font-bold tracking-widest uppercase text-emerald-600 mt-1">
                      REMAINING
                    </span>
                  </div>

                  {/* Expiry Details */}
                  <div className="bg-white p-3 rounded-xl border border-emerald-200 text-center shadow-sm">
                    <div className="flex items-center justify-center gap-1.5 text-xs text-slate-600 font-medium">
                      <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Valid Until</span>
                    </div>
                    <div className="text-xl font-bold text-slate-900 mt-0.5">
                      {formatTimeOnlyIST(activePass.expiresAt)}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      ({formatIST(activePass.expiresAt)?.split(',')[0]})
                    </div>
                    <div className="mt-2 text-[10px] text-emerald-700 font-semibold bg-emerald-100/70 py-0.5 px-2 rounded-full inline-block">
                      Validity: Exactly 30 Mins from HOD Approval
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Expired State Warning */}
            {activePass.status === 'EXPIRED' && (
              <div className="bg-rose-50 border-2 border-rose-500 rounded-2xl p-5 text-center">
                <AlertCircle className="w-8 h-8 text-rose-600 mx-auto mb-2" />
                <div className="text-lg font-black text-rose-800 uppercase">PASS EXPIRED</div>
                <p className="text-xs text-rose-600 mt-1">
                  The 30-minute validity window for this gate pass has ended.
                </p>
              </div>
            )}

            {/* Timestamps & Official Seal */}
            <div className="pt-2 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-600">
              <div className="space-y-1 w-full sm:w-auto">
                <div className="flex justify-between sm:justify-start gap-2">
                  <span className="text-slate-400">Request Submitted:</span>
                  <span className="font-medium text-slate-700">{formatIST(activePass.createdAt)}</span>
                </div>
                <div className="flex justify-between sm:justify-start gap-2">
                  <span className="text-slate-400">TG Approved:</span>
                  <span className="font-medium text-slate-700">{formatIST(activePass.tgDecidedAt)}</span>
                </div>
                <div className="flex justify-between sm:justify-start gap-2">
                  <span className="text-slate-400">HOD Approved:</span>
                  <span className="font-medium text-slate-700">{formatIST(activePass.hodDecidedAt)}</span>
                </div>
                <div className="flex justify-between sm:justify-start gap-2">
                  <span className="text-slate-400">Pass Activated:</span>
                  <span className="font-medium text-slate-700">{formatIST(activePass.passActivatedAt)}</span>
                </div>
              </div>

              {/* Digital Seal Graphic matching Reference */}
              <div className="flex flex-col items-center">
                <div className="w-24 h-24 rounded-full border-4 border-dashed border-emerald-600 flex flex-col items-center justify-center p-1 text-center bg-emerald-50/50 shadow-inner rotate-3">
                  <span className="text-[9px] font-black tracking-wider text-emerald-800 uppercase">SISTec</span>
                  <div className="w-6 h-6 rounded-full bg-emerald-600 text-white flex items-center justify-center my-0.5 shadow-sm">
                    <Check className="w-4 h-4 stroke-[3]" />
                  </div>
                  <span className="text-[8px] font-extrabold text-emerald-800 leading-none uppercase">HOD APPROVED</span>
                  <span className="text-[7px] text-emerald-700 font-bold tracking-tighter mt-0.5">DIGITALLY AUTHORIZED</span>
                </div>
                <span className="text-[10px] text-slate-400 mt-1 font-serif italic">Dean / HOD SISTec, Bhopal</span>
              </div>
            </div>
          </div>

          {/* Footer Motto */}
          <div className="bg-gradient-to-r from-blue-900 to-indigo-900 text-white text-center py-2.5 px-4 text-xs font-serif italic tracking-wide">
            "Empowering Minds... Enriching Futures..."
          </div>
        </div>
      </main>
    </div>
  );
}
