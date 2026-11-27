import React, { useState } from 'react';
import { QrCode, ShieldCheck, User } from 'lucide-react';
import { AuditEvent, GateScanRecord } from '../../types';
import { formatIST } from '../../utils/date';

interface AuditLogsViewProps {
  logs: AuditEvent[];
  gateScans?: GateScanRecord[];
  hasMoreLogs?: boolean;
  loadingMoreLogs?: boolean;
  onLoadMoreLogs?: () => void;
}

export const AuditLogsView: React.FC<AuditLogsViewProps> = ({
  logs,
  gateScans = [],
  hasMoreLogs = false,
  loadingMoreLogs = false,
  onLoadMoreLogs,
}) => {
  const [activeTab, setActiveTab] = useState<'AUDIT' | 'SCANS'>('AUDIT');

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
      <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          {activeTab === 'AUDIT' ? (
            <ShieldCheck className="w-5 h-5 text-[#1768eb]" />
          ) : (
            <QrCode className="w-5 h-5 text-[#1768eb]" />
          )}
          <h3 className="font-black text-lg sm:text-xl text-[#0b235a]">
            {activeTab === 'AUDIT'
              ? 'System Audit Trail (Append-Only)'
              : 'Security Gate QR Scans'}
          </h3>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={() => setActiveTab('AUDIT')}
            className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-extrabold transition-all tabular-nums ${
              activeTab === 'AUDIT'
                ? 'bg-[#1768eb] text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80'
            }`}
          >
            Audit Trail ({logs.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('SCANS')}
            className={`px-3.5 py-2 rounded-xl text-xs sm:text-sm font-extrabold transition-all tabular-nums ${
              activeTab === 'SCANS'
                ? 'bg-[#1768eb] text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80'
            }`}
          >
            Gate Scans ({gateScans.length})
          </button>
        </div>
      </div>

      {activeTab === 'AUDIT' ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#f4f7fc] text-[#0b235a] text-[13px] font-extrabold uppercase tracking-wide border-b border-slate-200">
                <tr>
                  <th className="p-4">Timestamp (IST)</th>
                  <th className="p-4">Actor</th>
                  <th className="p-4">Role</th>
                  <th className="p-4">Action</th>
                  <th className="p-4">Target / Request ID</th>
                  <th className="p-4">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-semibold text-slate-700">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-8 text-center text-slate-500 font-semibold">
                      No audit logs recorded yet.
                    </td>
                  </tr>
                ) : (
                  logs.map((log) => (
                    <tr key={log.id} className="hover:bg-[#f8faff] transition-colors">
                      <td className="p-4 font-mono text-xs font-bold text-slate-600 tabular-nums whitespace-nowrap">
                        {formatIST(log.timestamp)}
                      </td>
                      <td className="p-4 flex items-center gap-2 font-extrabold text-[#0b235a]">
                        <User className="w-4 h-4 text-slate-500 shrink-0" />
                        <span>{log.actorName}</span>
                      </td>
                      <td className="p-4">
                        <span
                          className={`px-2.5 py-1 rounded-full text-xs font-extrabold ${
                            log.actorRole === 'HOD'
                              ? 'bg-purple-100 text-purple-800'
                              : log.actorRole === 'TG'
                              ? 'bg-blue-100 text-blue-800'
                              : log.actorRole === 'GUARD'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {log.actorRole}
                        </span>
                      </td>
                      <td className="p-4 font-mono font-extrabold text-slate-900">
                        {log.action}
                      </td>
                      <td className="p-4 font-mono font-bold text-[#1768eb]">
                        {log.requestId || '—'}
                      </td>
                      <td className="p-4 text-slate-600 max-w-xs truncate">
                        {log.metadata ? JSON.stringify(log.metadata) : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {hasMoreLogs && onLoadMoreLogs && (
            <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex items-center justify-between text-xs font-bold text-slate-600">
              <span className="tabular-nums">Showing {logs.length} most recent audit events</span>
              <button
                type="button"
                disabled={loadingMoreLogs}
                onClick={onLoadMoreLogs}
                className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] font-extrabold disabled:opacity-50"
              >
                {loadingMoreLogs ? 'Loading…' : 'Load Older Audit Events'}
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#f4f7fc] text-[#0b235a] text-[13px] font-extrabold uppercase tracking-wide border-b border-slate-200">
              <tr>
                <th className="p-4">Scanned At (IST)</th>
                <th className="p-4">Pass / Request ID</th>
                <th className="p-4">Guard Name</th>
                <th className="p-4">Result</th>
                <th className="p-4">Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-semibold text-slate-700">
              {gateScans.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-slate-500 font-semibold">
                    No QR gate scans recorded yet.
                  </td>
                </tr>
              ) : (
                gateScans.map((scan) => (
                  <tr key={scan.id} className="hover:bg-[#f8faff] transition-colors">
                    <td className="p-4 font-mono text-xs font-bold text-slate-600 tabular-nums whitespace-nowrap">
                      {formatIST(scan.scannedAt)}
                    </td>
                    <td className="p-4 font-mono font-bold text-[#1768eb] whitespace-nowrap">
                      {scan.requestId || 'INVALID_QR'}
                    </td>
                    <td className="p-4 font-extrabold text-[#0b235a] whitespace-nowrap">
                      {scan.guardName}
                    </td>
                    <td className="p-4 whitespace-nowrap">
                      <span
                        className={`px-2.5 py-1 rounded-full text-xs font-extrabold ${
                          scan.result === 'VERIFIED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-rose-100 text-rose-800'
                        }`}
                      >
                        {scan.result}
                      </span>
                    </td>
                    <td className="p-4 text-slate-700">{scan.reason}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
