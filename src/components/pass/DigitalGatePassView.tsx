import React, { useState, useEffect } from 'react';
import { 
  Users, 
  ShieldCheck, 
  CheckCircle2, 
  Calendar, 
  Check, 
  AlertCircle,
  Printer,
  QrCode
} from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { GatePassRequest } from '../../types';
import { buildGatePassQrPayload } from '../../services/passService';
import { formatIST, formatTimeOnlyIST, formatCountdown, getRemainingSeconds } from '../../utils/date';
import { subscribeServerClockSync } from '../../utils/serverTime';
import { StudentPhoto } from '../common/StudentPhoto';

interface DigitalGatePassViewProps {
  pass: GatePassRequest;
  onPrint?: () => void;
  hidePrintButton?: boolean;
}

export const DigitalGatePassView: React.FC<DigitalGatePassViewProps> = ({
  pass,
  onPrint,
  hidePrintButton = false,
}) => {
  const [remainingSec, setRemainingSec] = useState<number>(() => getRemainingSeconds(pass.expiresAt));

  useEffect(() => {
    const refreshRemaining = () => {
      setRemainingSec(getRemainingSeconds(pass.expiresAt));
    };
    refreshRemaining();
    const unsubSync = subscribeServerClockSync(refreshRemaining);
    const timer = setInterval(refreshRemaining, 1000);
    return () => {
      clearInterval(timer);
      unsubSync();
    };
  }, [pass.expiresAt]);

  const isExpired =
    pass.status === 'EXPIRED' || (typeof pass.expiresAt === 'number' && remainingSec <= 0);

  return (
    <div className="flex flex-col items-center">
      {/* Print Control (Hidden when printing or when viewing inside Guard scanner) */}
      {!hidePrintButton && (
        <div className="w-full max-w-xl flex justify-end mb-3 no-print">
          <button
            onClick={() => {
              if (onPrint) onPrint();
              else window.print();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold rounded-lg shadow-sm transition-all"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print A4 Pass</span>
          </button>
        </div>
      )}

      {/* Main A4-proportioned Card */}
      <div className="w-full max-w-xl bg-white rounded-2xl shadow-xl border border-slate-200 overflow-hidden text-slate-800 print:shadow-none print:border-none print:max-w-none">
        {/* Top Header - SISTec Institutional Banner */}
        <div className="relative bg-gradient-to-r from-blue-900 via-indigo-900 to-blue-950 text-white p-5 print:p-4">
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-3">
              <img 
                src="/assets/sistec-logo.png" 
                alt="SISTec Logo" 
                className="h-16 w-auto bg-white rounded-lg p-1 shadow-md print:h-14"
                onError={(e) => { (e.target as HTMLElement).style.display = 'none'; }}
              />
              <div>
                <h2 className="text-2xl font-black tracking-tight leading-none text-white print:text-xl">SISTec</h2>
                <p className="text-xs font-bold tracking-wider uppercase text-yellow-400 mt-1">
                  Sagar Institute of Science and Technology
                </p>
                <p className="text-[11px] text-slate-300">Bhopal, Madhya Pradesh</p>
              </div>
            </div>
          </div>

          {/* Document Title Banner */}
          <div className="mt-4 bg-blue-950/95 border-t border-b border-blue-400/30 py-1.5 text-center -mx-5">
            <span className="text-sm font-extrabold tracking-widest uppercase text-white drop-shadow">
              DIGITAL GATE PASS
            </span>
          </div>
        </div>

        {/* Pass Content Body */}
        <div className="p-6 space-y-6 print:p-4 print:space-y-4">
          {/* Student Profile Row */}
          <div className="flex flex-col sm:flex-row gap-5 items-start">
            {/* Live Camera Photo Container */}
            <div className="w-32 h-40 bg-slate-100 rounded-xl border-2 border-slate-300 shadow-sm overflow-hidden flex-shrink-0 flex items-center justify-center relative print:w-28 print:h-36">
              <StudentPhoto
                photoVersionId={pass.photoVersionId}
                legacyPhotoUrl={pass.photoUrl}
                alt="Student Registration Photograph"
                className="w-full h-full"
                imgClassName="w-full h-full object-cover object-top"
              />
              <div className="absolute bottom-1 bg-black/70 text-white text-[9px] px-2 py-0.5 rounded-full font-mono font-medium tracking-wide">
                LIVE PHOTO
              </div>
            </div>

            {/* Student Details Grid */}
            <div className="flex-1 space-y-1.5 text-sm print:text-xs">
              <div className="flex justify-between border-b border-slate-100 pb-1">
                <span className="text-slate-500 font-medium">Gate Pass No.</span>
                <span className="font-bold text-slate-900 font-mono">: {pass.gatePassNo}</span>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1">
                <span className="text-slate-500 font-medium">Student Name</span>
                <span className="font-bold text-slate-900">: {pass.studentName}</span>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1">
                <span className="text-slate-500 font-medium">Branch</span>
                <span className="font-semibold text-slate-800 text-right">: {pass.branch}</span>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1">
                <span className="text-slate-500 font-medium">Academic Batch</span>
                <span className="font-semibold text-slate-800">: {pass.academicBatch}</span>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-1">
                <span className="text-slate-500 font-medium">Parent Contact</span>
                <span className="font-mono text-slate-800">: {pass.parentContact}</span>
              </div>
              <div className="flex justify-between pb-1">
                <span className="text-slate-500 font-medium">Reason</span>
                <span className="font-semibold text-indigo-700">: {pass.reason}</span>
              </div>
            </div>
          </div>

          {/* Approval Badges */}
          <div className="grid grid-cols-2 gap-3">
            {pass.hodOverride === true && !pass.tgDecidedAt ? (
              <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3 flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-amber-700" />
                    <span>TG Absent</span>
                  </div>
                  <div className="mt-1 inline-flex items-center px-2 py-0.5 rounded-md border border-amber-300 bg-amber-100/80 text-amber-900 text-[10px] font-extrabold">
                    HOD override (TG absent)
                  </div>
                </div>
                <AlertCircle className="w-5 h-5 text-amber-600 flex-shrink-0" />
              </div>
            ) : (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between">
                <div>
                  <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-blue-600" />
                    <span>TG Approved</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {formatIST(pass.tgDecidedAt)}
                  </div>
                </div>
                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
              </div>
            )}

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 flex items-center justify-between">
              <div>
                <div className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-indigo-600" />
                  <span>HOD Approved</span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {formatIST(pass.hodDecidedAt)}
                </div>
              </div>
              <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
            </div>
          </div>

          {/* ACTIVE PASS Green Container */}
          {!isExpired && pass.status === 'APPROVED_ACTIVE' && (
            <div className="bg-emerald-50/70 border-2 border-emerald-500 rounded-2xl p-5 relative overflow-hidden shadow-sm print:p-4">
              <div className="text-center font-black text-emerald-800 tracking-wider text-base uppercase mb-3">
                ACTIVE PASS
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                {/* Circular Reverse Countdown Display */}
                <div className="flex flex-col items-center justify-center p-3 bg-white rounded-xl border border-emerald-200 shadow-sm">
                  <div className="text-3xl font-extrabold font-mono text-emerald-700 tracking-tight print:text-2xl">
                    {formatCountdown(remainingSec)}
                  </div>
                  <span className="text-[10px] font-bold tracking-widest uppercase text-emerald-600 mt-1">
                    REMAINING
                  </span>
                </div>

                {/* Expiry Details */}
                <div className="bg-white p-3 rounded-xl border border-emerald-200 text-center shadow-sm">
                  <div className="flex items-center justify-center gap-1.5 text-xs text-slate-600 font-medium">
                    <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Valid Until</span>
                  </div>
                  <div className="text-xl font-bold text-slate-900 mt-0.5 print:text-lg">
                    {formatTimeOnlyIST(pass.expiresAt)}
                  </div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    ({formatIST(pass.expiresAt)?.split(',')[0]})
                  </div>
                  <div className="mt-2 text-[10px] text-emerald-700 font-semibold bg-emerald-100/70 py-0.5 px-2 rounded-full inline-block">
                    Validity: Exactly 30 Minutes from HOD Approval
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* EXPIRED Banner */}
          {isExpired && (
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
                <span className="font-medium text-slate-700">{formatIST(pass.createdAt)}</span>
              </div>
              {pass.hodOverride === true && !pass.tgDecidedAt ? (
                <div className="flex justify-between sm:justify-start gap-2">
                  <span className="text-slate-400">Approval Route:</span>
                  <span className="font-semibold text-amber-800">HOD override (TG absent)</span>
                </div>
              ) : (
                <div className="flex justify-between sm:justify-start gap-2">
                  <span className="text-slate-400">TG Approved:</span>
                  <span className="font-medium text-slate-700">{formatIST(pass.tgDecidedAt)}</span>
                </div>
              )}
              <div className="flex justify-between sm:justify-start gap-2">
                <span className="text-slate-400">HOD Approved:</span>
                <span className="font-medium text-slate-700">{formatIST(pass.hodDecidedAt)}</span>
              </div>
              <div className="flex justify-between sm:justify-start gap-2">
                <span className="text-slate-400">Pass Activated:</span>
                <span className="font-medium text-slate-700">{formatIST(pass.passActivatedAt)}</span>
              </div>
            </div>

            {/* Unique Gate Scan QR Code & Official Digital Seal */}
            <div className="flex items-center gap-4 shrink-0">
              {pass.qrNonce && (
                <div className="flex flex-col items-center">
                  {!isExpired && pass.status === 'APPROVED_ACTIVE' ? (
                    <div className="bg-white border-2 border-slate-200 rounded-xl p-1.5 shadow-sm">
                      <QRCodeSVG
                        value={buildGatePassQrPayload(pass.id, pass.qrNonce)}
                        size={104}
                        level="H"
                        includeMargin={true}
                        bgColor="#ffffff"
                        fgColor="#0f172a"
                      />
                    </div>
                  ) : (
                    <div className="w-[104px] h-[104px] rounded-xl border-2 border-rose-200 bg-rose-50/70 flex flex-col items-center justify-center p-2 text-center relative overflow-hidden">
                      <QrCode className="w-10 h-10 text-rose-200" />
                      <span className="mt-1 px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-black tracking-wider uppercase shadow-sm">
                        EXPIRED
                      </span>
                    </div>
                  )}
                  <span className="text-[10px] font-bold text-slate-500 mt-1">
                    {!isExpired && pass.status === 'APPROVED_ACTIVE' ? 'Gate Scan QR' : 'PASS EXPIRED'}
                  </span>
                </div>
              )}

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
        </div>

        {/* Footer Ribbon */}
        <div className="bg-gradient-to-r from-blue-900 to-indigo-900 text-white text-center py-2.5 px-4 text-xs font-serif italic tracking-wide">
          "Empowering Minds... Enriching Futures..."
        </div>
      </div>
    </div>
  );
};

