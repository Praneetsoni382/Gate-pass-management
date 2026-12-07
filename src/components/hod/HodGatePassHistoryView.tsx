import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  Filter,
  RotateCcw,
  Eye,
  FileText,
  Calendar,
} from 'lucide-react';
import { GatePassRequest, TGProfile } from '../../types';
import { formatIST } from '../../utils/date';
import { firestoreCacheService } from '../../services/cache';
import {
  HodHistoryFilters,
  HodHistoryStatusFilter,
  filterHodHistoryRequests,
  getHodRequestDisplayStatus,
} from '../../utils/historyFilters';

interface HodGatePassHistoryViewProps {
  hodUid?: string;
  allRequests: GatePassRequest[];
  tgs: TGProfile[];
  onOpenPass: (req: GatePassRequest) => void;
  hasMoreServerHistory?: boolean;
  loadingMoreHistory?: boolean;
  onLoadMoreHistory?: () => void;
}

const DEFAULT_FILTERS: HodHistoryFilters = {
  studentName: '',
  branch: 'ALL',
  tgUid: 'ALL',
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

export const HodGatePassHistoryView: React.FC<HodGatePassHistoryViewProps> = ({
  hodUid = '',
  allRequests,
  tgs,
  onOpenPass,
  hasMoreServerHistory = false,
  loadingMoreHistory = false,
  onLoadMoreHistory,
}) => {
  const [filters, setFilters] = useState<HodHistoryFilters>(DEFAULT_FILTERS);
  const [pageSize, setPageSize] = useState(25);

  useEffect(() => {
    if (!hodUid) return;
    let active = true;
    void firestoreCacheService
      .getUiPref<HodHistoryFilters>(hodUid, 'hodHistoryFilters', DEFAULT_FILTERS)
      .then((saved) => {
        if (active && saved) setFilters({ ...DEFAULT_FILTERS, ...saved });
      });
    return () => {
      active = false;
    };
  }, [hodUid]);

  useEffect(() => {
    if (!hodUid) return;
    void firestoreCacheService.setUiPref(hodUid, 'hodHistoryFilters', filters);
  }, [hodUid, filters]);

  const branchOptions = useMemo(() => {
    const set = new Set<string>();
    allRequests.forEach((r) => {
      if (r.branch?.trim()) set.add(r.branch.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allRequests]);

  const tgOptions = useMemo(() => {
    const map = new Map<string, string>();
    tgs.forEach((t) => {
      if (t.uid && t.fullName) map.set(t.uid, t.fullName);
    });
    allRequests.forEach((r) => {
      if (r.tgUid && r.tgName && !map.has(r.tgUid)) {
        map.set(r.tgUid, r.tgName);
      }
    });
    return Array.from(map.entries())
      .map(([uid, name]) => ({ uid, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [tgs, allRequests]);

  const filteredRequests = useMemo(() => {
    return filterHodHistoryRequests(allRequests, filters);
  }, [allRequests, filters]);

  const hasActiveFilters =
    filters.studentName.trim() !== '' ||
    filters.branch !== 'ALL' ||
    filters.tgUid !== 'ALL' ||
    filters.dateFrom !== '' ||
    filters.dateTo !== '' ||
    filters.status !== 'ALL';

  const visibleRequests = filteredRequests.slice(0, pageSize);

  return (
    <div className="space-y-5">
      {/* Header & Combined Filter Panel */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#ebf3ff] text-[#1768eb] flex items-center justify-center shrink-0">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg sm:text-xl font-black text-[#0b235a]">
                Gate Pass History
              </h3>
              <p className="text-xs sm:text-sm font-medium text-slate-600">
                Complete college-wide gate pass records with combined filtering across stage, TG, branch, and IST dates.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs sm:text-sm font-bold text-slate-700 tabular-nums">
              Showing {filteredRequests.length} of {allRequests.length} record(s)
            </span>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => setFilters(DEFAULT_FILTERS)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-extrabold text-[#0b235a] transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Clear All</span>
              </button>
            )}
          </div>
        </div>

        {/* Multi-Criteria AND Filter Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3 text-xs">
          {/* Student Name */}
          <div className="space-y-1">
            <label
              htmlFor="hod-history-student"
              className="block font-extrabold text-slate-700"
            >
              Student Name
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                id="hod-history-student"
                type="text"
                value={filters.studentName}
                onChange={(e) =>
                  setFilters((prev) => ({ ...prev, studentName: e.target.value }))
                }
                placeholder="Search student name…"
                className="w-full pl-8 pr-3 py-2 border border-slate-300 rounded-xl bg-white text-slate-800 font-medium outline-none focus:ring-2 focus:ring-[#1768eb]"
              />
            </div>
          </div>

          {/* Branch */}
          <div className="space-y-1">
            <label
              htmlFor="hod-history-branch"
              className="block font-extrabold text-slate-700"
            >
              Branch
            </label>
            <select
              id="hod-history-branch"
              value={filters.branch}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, branch: e.target.value }))
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-slate-800 font-medium outline-none focus:ring-2 focus:ring-[#1768eb]"
            >
              <option value="ALL">All Branches</option>
              {branchOptions.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>

          {/* Assigned TG */}
          <div className="space-y-1">
            <label
              htmlFor="hod-history-tg"
              className="block font-extrabold text-slate-700"
            >
              Assigned TG
            </label>
            <select
              id="hod-history-tg"
              value={filters.tgUid}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, tgUid: e.target.value }))
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-slate-800 font-medium outline-none focus:ring-2 focus:ring-[#1768eb]"
            >
              <option value="ALL">All TGs</option>
              {tgOptions.map((tg) => (
                <option key={tg.uid} value={tg.uid}>
                  {tg.name}
                </option>
              ))}
            </select>
          </div>

          {/* Date From (IST) */}
          <div className="space-y-1">
            <label
              htmlFor="hod-history-from"
              className="block font-extrabold text-slate-700 flex items-center gap-1"
            >
              <Calendar className="w-3 h-3 text-slate-500" />
              <span>Date From (IST)</span>
            </label>
            <input
              id="hod-history-from"
              type="date"
              value={filters.dateFrom}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, dateFrom: e.target.value }))
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-slate-800 font-medium tabular-nums outline-none focus:ring-2 focus:ring-[#1768eb]"
            />
          </div>

          {/* Date To (IST) */}
          <div className="space-y-1">
            <label
              htmlFor="hod-history-to"
              className="block font-extrabold text-slate-700 flex items-center gap-1"
            >
              <Calendar className="w-3 h-3 text-slate-500" />
              <span>Date To (IST)</span>
            </label>
            <input
              id="hod-history-to"
              type="date"
              value={filters.dateTo}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, dateTo: e.target.value }))
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-slate-800 font-medium tabular-nums outline-none focus:ring-2 focus:ring-[#1768eb]"
            />
          </div>

          {/* Status */}
          <div className="space-y-1">
            <label
              htmlFor="hod-history-status"
              className="block font-extrabold text-slate-700 flex items-center gap-1"
            >
              <Filter className="w-3 h-3 text-slate-500" />
              <span>Status</span>
            </label>
            <select
              id="hod-history-status"
              value={filters.status}
              onChange={(e) =>
                setFilters((prev) => ({
                  ...prev,
                  status: e.target.value as HodHistoryStatusFilter,
                }))
              }
              className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-slate-800 font-medium outline-none focus:ring-2 focus:ring-[#1768eb]"
            >
              <option value="ALL">All Statuses</option>
              <option value="PENDING">Pending (TG or HOD)</option>
              <option value="TG_APPROVED">TG Approved (Awaiting HOD)</option>
              <option value="HOD_APPROVED">HOD Approved (All)</option>
              <option value="ACTIVE">Active Pass</option>
              <option value="EXPIRED">Expired</option>
            </select>
          </div>
        </div>
      </div>

      {/* History Data Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {filteredRequests.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <FileText className="w-10 h-10 text-slate-300 mx-auto" />
            <div className="space-y-1">
              <p className="text-base font-black text-[#0b235a]">
                {allRequests.length === 0
                  ? 'No Gate Pass Requests Recorded Yet'
                  : 'No Records Match Selected Filters'}
              </p>
              <p className="text-sm font-medium text-slate-500">
                {allRequests.length === 0
                  ? 'Submitted gate pass requests across the college will appear here.'
                  : 'Try adjusting the branch, TG, IST date range, or status filters.'}
              </p>
            </div>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => setFilters(DEFAULT_FILTERS)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1768eb] hover:bg-[#1255c7] text-white text-xs font-extrabold"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Clear All Filters</span>
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#f4f7fc] text-[#0b235a] text-[12px] font-extrabold uppercase tracking-wide border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3.5">Pass #</th>
                    <th className="px-4 py-3.5">Student Name</th>
                    <th className="px-4 py-3.5">Institutional ID</th>
                    <th className="px-4 py-3.5">Branch / Batch</th>
                    <th className="px-4 py-3.5">Assigned TG</th>
                    <th className="px-4 py-3.5">Request Date (IST)</th>
                    <th className="px-4 py-3.5">Approval Stage</th>
                    <th className="px-4 py-3.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-[13px] font-semibold text-slate-700">
                  {visibleRequests.map((req) => {
                    const statusMeta = getHodRequestDisplayStatus(req);
                    return (
                      <tr key={req.id} className="hover:bg-[#f8faff] transition-colors">
                        <td className="px-4 py-3.5 font-mono font-extrabold text-[#1768eb] whitespace-nowrap tabular-nums">
                          {req.gatePassNo}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="font-extrabold text-[#0b235a]">
                            {req.studentName}
                          </div>
                          <div className="text-xs text-slate-500 font-medium truncate max-w-[200px]">
                            {req.reason}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-xs text-slate-700 whitespace-nowrap">
                          {req.studentLoginId}
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="text-slate-800 font-bold">{req.branch}</div>
                          <div className="text-xs text-slate-500 font-mono">
                            Batch: {req.academicBatch}
                          </div>
                        </td>
                        <td className="px-4 py-3.5 text-slate-800 font-bold whitespace-nowrap">
                          {req.tgName}
                        </td>
                        <td className="px-4 py-3.5 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {formatIST(req.createdAt)}
                        </td>
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <span
                            className={`inline-block px-2.5 py-1 rounded-md border text-xs font-extrabold ${
                              TONE_CLASSES[statusMeta.tone] || TONE_CLASSES.slate
                            }`}
                          >
                            {statusMeta.label}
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
                            onClick={() => onOpenPass(req)}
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

            {(filteredRequests.length > visibleRequests.length || (hasMoreServerHistory && onLoadMoreHistory)) && (
              <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-slate-600">
                <span className="tabular-nums">
                  Showing {visibleRequests.length} of {filteredRequests.length} loaded matching records
                </span>
                <div className="flex items-center gap-2">
                  {filteredRequests.length > visibleRequests.length && (
                    <button
                      type="button"
                      onClick={() => setPageSize((prev) => prev + 25)}
                      className="px-3.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-[#0b235a] font-extrabold"
                    >
                      Show 25 More
                    </button>
                  )}
                  {hasMoreServerHistory && onLoadMoreHistory && (
                    <button
                      type="button"
                      disabled={loadingMoreHistory}
                      onClick={onLoadMoreHistory}
                      className="px-3.5 py-1.5 rounded-lg border border-blue-300 bg-blue-50 hover:bg-blue-100 text-[#0b235a] font-extrabold disabled:opacity-50"
                    >
                      {loadingMoreHistory ? 'Loading Archive…' : 'Load Older Records'}
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
