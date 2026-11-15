import React from 'react';
import { ShieldCheck, User } from 'lucide-react';
import { AuditEvent } from '../../types';
import { formatIST } from '../../utils/date';

interface AuditLogsViewProps {
  logs: AuditEvent[];
}

export const AuditLogsView: React.FC<AuditLogsViewProps> = ({ logs }) => {
  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
      <div className="p-5 border-b border-slate-200 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="w-5 h-5 text-indigo-600" />
          <h3 className="font-bold text-base text-slate-900">System Audit Trail (Append-Only)</h3>
        </div>
        <span className="text-xs text-slate-500 font-mono">{logs.length} logged events</span>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50 text-slate-500 font-bold uppercase tracking-wider border-b border-slate-200">
            <tr>
              <th className="p-3.5">Timestamp (IST)</th>
              <th className="p-3.5">Actor</th>
              <th className="p-3.5">Role</th>
              <th className="p-3.5">Action</th>
              <th className="p-3.5">Target / Request ID</th>
              <th className="p-3.5">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
            {logs.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-8 text-center text-slate-400">
                  No audit logs recorded yet.
                </td>
              </tr>
            ) : (
              logs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50/80 transition-colors">
                  <td className="p-3.5 font-mono text-slate-500 whitespace-nowrap">
                    {formatIST(log.timestamp)}
                  </td>
                  <td className="p-3.5 flex items-center gap-1.5 font-semibold text-slate-900">
                    <User className="w-3.5 h-3.5 text-slate-400" />
                    <span>{log.actorName}</span>
                  </td>
                  <td className="p-3.5">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        log.actorRole === 'HOD'
                          ? 'bg-purple-100 text-purple-800'
                          : log.actorRole === 'TG'
                          ? 'bg-blue-100 text-blue-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {log.actorRole}
                    </span>
                  </td>
                  <td className="p-3.5 font-mono font-bold text-slate-800">
                    {log.action}
                  </td>
                  <td className="p-3.5 font-mono text-indigo-600">
                    {log.requestId || '—'}
                  </td>
                  <td className="p-3.5 text-slate-500 max-w-xs truncate">
                    {log.metadata ? JSON.stringify(log.metadata) : '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
