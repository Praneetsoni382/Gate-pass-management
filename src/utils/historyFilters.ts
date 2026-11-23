import { GatePassRequest } from '../types';
import { getEstimatedServerNow } from './serverTime';

function isLogicallyExpiredByServerClock(
  req: GatePassRequest,
  nowMs = getEstimatedServerNow()
): boolean {
  if (req.status === 'EXPIRED') return true;
  if (req.status !== 'APPROVED_ACTIVE') return false;
  const expiresAt =
    typeof req.expiresAt === 'number' && req.expiresAt > 0
      ? req.expiresAt
      : typeof req.passActivatedAt === 'number' && req.passActivatedAt > 0
      ? req.passActivatedAt + 30 * 60 * 1000
      : 0;
  return expiresAt > 0 && nowMs >= expiresAt;
}

export type HodHistoryStatusFilter =
  | 'ALL'
  | 'PENDING'
  | 'TG_APPROVED'
  | 'HOD_APPROVED'
  | 'ACTIVE'
  | 'EXPIRED';

export type TgHistoryStatusFilter =
  | 'ALL'
  | 'PENDING'
  | 'APPROVED'
  | 'HOD_APPROVED';

export interface HodHistoryFilters {
  studentName: string;
  branch: string;
  tgUid: string;
  dateFrom: string;
  dateTo: string;
  status: HodHistoryStatusFilter;
}

export interface TgHistoryFilters {
  branch: string;
  dateFrom: string;
  dateTo: string;
  status: TgHistoryStatusFilter;
}

const istDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Returns a YYYY-MM-DD calendar date key in Asia/Kolkata (IST).
 */
export function getISTDateKey(timestampMs?: number): string {
  if (typeof timestampMs !== 'number' || !Number.isFinite(timestampMs)) {
    return '';
  }
  return istDateFormatter.format(new Date(timestampMs));
}

/**
 * Inclusive IST calendar-day comparison. Both boundary dates are included.
 */
export function matchesISTDateRange(
  timestampMs: number | undefined,
  dateFrom: string,
  dateTo: string
): boolean {
  const cleanFrom = dateFrom.trim();
  const cleanTo = dateTo.trim();
  if (!cleanFrom && !cleanTo) return true;
  const dateKey = getISTDateKey(timestampMs);
  if (!dateKey) return false;
  if (cleanFrom && dateKey < cleanFrom) return false;
  if (cleanTo && dateKey > cleanTo) return false;
  return true;
}

export function filterPendingHodRequests(
  requests: GatePassRequest[],
  searchQuery: string
): GatePassRequest[] {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return requests;
  return requests.filter((req) => {
    return (
      req.studentName.toLowerCase().includes(q) ||
      req.studentLoginId.toLowerCase().includes(q) ||
      req.branch.toLowerCase().includes(q) ||
      req.tgName.toLowerCase().includes(q) ||
      req.gatePassNo.toLowerCase().includes(q)
    );
  });
}

export interface HistoryStatusMeta {
  label: string;
  detail: string;
  tone: 'amber' | 'sky' | 'emerald' | 'slate' | 'rose';
}

export function getHodRequestDisplayStatus(
  req: GatePassRequest,
  nowMs = getEstimatedServerNow()
): HistoryStatusMeta {
  if (isLogicallyExpiredByServerClock(req, nowMs)) {
    return {
      label: req.hodDecision === 'APPROVED' ? 'HOD Approved · Expired' : 'Expired',
      detail: '30m Validity Elapsed',
      tone: 'slate',
    };
  }

  switch (req.status) {
    case 'PENDING_TG':
      return {
        label: 'Pending TG',
        detail: 'Awaiting Teacher Guardian',
        tone: 'amber',
      };
    case 'PENDING_HOD':
      return {
        label: 'TG Approved',
        detail: 'Awaiting HOD Approval',
        tone: 'sky',
      };
    case 'APPROVED_ACTIVE':
      return {
        label: 'HOD Approved · Active',
        detail: 'Pass Currently Active',
        tone: 'emerald',
      };
    case 'EXPIRED':
      return {
        label: req.hodDecision === 'APPROVED' ? 'HOD Approved · Expired' : 'Expired',
        detail: '30m Validity Elapsed',
        tone: 'slate',
      };
    case 'REJECTED_TG':
      return {
        label: 'Rejected by TG',
        detail: 'Declined at TG Stage',
        tone: 'rose',
      };
    case 'REJECTED_HOD':
      return {
        label: 'Rejected by HOD',
        detail: 'Declined at HOD Stage',
        tone: 'rose',
      };
    default:
      return {
        label: String(req.status),
        detail: '',
        tone: 'slate',
      };
  }
}

export function matchesHodHistoryStatus(
  req: GatePassRequest,
  status: HodHistoryStatusFilter,
  nowMs = getEstimatedServerNow()
): boolean {
  switch (status) {
    case 'ALL':
      return true;
    case 'PENDING':
      return req.status === 'PENDING_TG' || req.status === 'PENDING_HOD';
    case 'TG_APPROVED':
      return req.status === 'PENDING_HOD';
    case 'HOD_APPROVED':
      return (
        req.status === 'APPROVED_ACTIVE' ||
        req.hodDecision === 'APPROVED'
      );
    case 'ACTIVE':
      return req.status === 'APPROVED_ACTIVE' && !isLogicallyExpiredByServerClock(req, nowMs);
    case 'EXPIRED':
      return isLogicallyExpiredByServerClock(req, nowMs);
    default:
      return true;
  }
}

export function filterHodHistoryRequests(
  requests: GatePassRequest[],
  filters: HodHistoryFilters
): GatePassRequest[] {
  const q = filters.studentName.trim().toLowerCase();
  const nowMs = getEstimatedServerNow();
  return requests.filter((req) => {
    if (q && !req.studentName.toLowerCase().includes(q)) return false;
    if (filters.branch && filters.branch !== 'ALL' && req.branch !== filters.branch) {
      return false;
    }
    if (filters.tgUid && filters.tgUid !== 'ALL' && req.tgUid !== filters.tgUid) {
      return false;
    }
    if (!matchesISTDateRange(req.createdAt, filters.dateFrom, filters.dateTo)) {
      return false;
    }
    if (!matchesHodHistoryStatus(req, filters.status, nowMs)) {
      return false;
    }
    return true;
  });
}

export function getTgRequestDisplayStatus(
  req: GatePassRequest,
  nowMs = getEstimatedServerNow()
): HistoryStatusMeta {
  if (isLogicallyExpiredByServerClock(req, nowMs)) {
    return {
      label: req.hodDecision === 'APPROVED' ? 'HOD Approved' : 'Expired',
      detail: 'Pass Expired',
      tone: 'slate',
    };
  }

  switch (req.status) {
    case 'PENDING_TG':
      return {
        label: 'Pending',
        detail: 'Awaiting TG Approval',
        tone: 'amber',
      };
    case 'PENDING_HOD':
      return {
        label: 'Approved',
        detail: 'TG Approved · Awaiting HOD',
        tone: 'sky',
      };
    case 'APPROVED_ACTIVE':
      return {
        label: 'HOD Approved',
        detail: 'Active Gate Pass',
        tone: 'emerald',
      };
    case 'EXPIRED':
      return {
        label: req.hodDecision === 'APPROVED' ? 'HOD Approved' : 'Expired',
        detail: 'Pass Expired',
        tone: 'slate',
      };
    case 'REJECTED_TG':
    case 'REJECTED_HOD':
      return {
        label: 'Rejected',
        detail: req.status === 'REJECTED_TG' ? 'Rejected by TG' : 'Rejected by HOD',
        tone: 'rose',
      };
    default:
      return {
        label: String(req.status),
        detail: '',
        tone: 'slate',
      };
  }
}

export function matchesTgHistoryStatus(
  req: GatePassRequest,
  status: TgHistoryStatusFilter
): boolean {
  switch (status) {
    case 'ALL':
      return true;
    case 'PENDING':
      return req.status === 'PENDING_TG';
    case 'APPROVED':
      return req.status === 'PENDING_HOD';
    case 'HOD_APPROVED':
      return req.status === 'APPROVED_ACTIVE' || req.hodDecision === 'APPROVED';
    default:
      return true;
  }
}

export function filterTgHistoryRequests(
  requests: GatePassRequest[],
  filters: TgHistoryFilters
): GatePassRequest[] {
  return requests.filter((req) => {
    if (filters.branch && filters.branch !== 'ALL' && req.branch !== filters.branch) {
      return false;
    }
    if (!matchesISTDateRange(req.createdAt, filters.dateFrom, filters.dateTo)) {
      return false;
    }
    if (!matchesTgHistoryStatus(req, filters.status)) {
      return false;
    }
    return true;
  });
}
