import React, { useCallback, useEffect, useState } from 'react';
import { QrCode, RefreshCw, AlertTriangle } from 'lucide-react';
import { GateScanRecord } from '../../types';
import { guardScanService } from '../../services/guardScanService';
import { formatIST } from '../../utils/date';
import { formatUserErrorMessage } from '../../utils/errorMessage';

export const GateScansView: React.FC = () => {
  const [scans, setScans] = useState<GateScanRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadScans = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const items = await guardScanService.fetchRecentGateScansForHOD(50, forceRefresh);
      setScans(items);
    } catch (err: unknown) {
      setError(formatUserErrorMessage(err, 'Unable to load security gate scans right now.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadScans(false);
  }, [loadScans]);

  return (
    <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
      <div className="p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <QrCode className="w-5 h-5 text-[#1768eb]" />
          <div>
            <h3 className="font-black text-lg sm:text-xl text-[#0b235a]">
              Security Gate QR Scans
            </h3>
            <p className="text-xs font-semibold text-slate-500">
              Latest 50 verified security gate exit scans
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={loading || refreshing}
          onClick={() => void loadScans(true)}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] text-xs font-extrabold transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
        </button>
      </div>

      {error && (
        <div className="m-4 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm font-semibold flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
          <span>{error}</span>
        </div>
      )}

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
            {loading ? (
              <tr>
                <td colSpan={5} className="p-8 text-center text-slate-500 font-semibold">
                  Loading security gate scans…
                </td>
              </tr>
            ) : scans.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-8 text-center text-slate-500 font-semibold">
                  No verified QR gate scans recorded yet.
                </td>
              </tr>
            ) : (
              scans.map((scan) => (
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
    </div>
  );
};
