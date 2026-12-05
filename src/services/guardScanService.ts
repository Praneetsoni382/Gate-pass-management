import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  db,
  handleFirestoreError,
  logFirestoreError,
  OperationType,
  timestampToMillis,
} from '../firebase';
import { GatePassRequest, GateScanRecord, GateScanResult } from '../types';
import {
  constantTimeHexEqual,
  PASS_VALIDITY_MS,
  parseGatePassQrPayload,
  passService,
} from './passService';
import {
  getEstimatedServerNow,
  hasSyncedServerClock,
  isServerClockStale,
  syncServerTimeOffset,
} from '../utils/serverTime';

const GATE_SCANS_COL = 'gateScans';

// Session-local memory of verified pass timestamps so re-scans display
// "Previously scanned at <time>" without requiring read access on gateScans.
const sessionScanTimestamps = new Map<string, number>();
let cachedHodGateScans: GateScanRecord[] | null = null;

export function clearGuardScanSessionCache(): void {
  sessionScanTimestamps.clear();
  cachedHodGateScans = null;
}

export interface GuardVerificationOutcome {
  result: GateScanResult;
  reason: string;
  requestId: string;
  pass?: GatePassRequest;
  previousScanAt?: number;
  scanRecordWritten: boolean;
}

async function writeGateScanRecord(params: {
  requestId: string;
  guardUid: string;
  guardName: string;
  result: GateScanResult;
  reason: string;
}): Promise<boolean> {
  const safeReqId = /^[a-zA-Z0-9_-]{1,128}$/.test(params.requestId)
    ? params.requestId
    : 'INVALID_QR';
  const rand = crypto.getRandomValues(new Uint32Array(2));
  const scanId = `scan_${Date.now()}_${rand[0].toString(36)}${rand[1].toString(36)}`.slice(0, 120);

  try {
    await setDoc(doc(db, GATE_SCANS_COL, scanId), {
      requestId: safeReqId,
      guardUid: params.guardUid,
      guardName: (params.guardName || 'Security Guard').trim().slice(0, 100),
      result: params.result,
      reason: (params.reason || params.result).trim().slice(0, 200),
      scannedAt: serverTimestamp(),
    });
    return true;
  } catch (error) {
    logFirestoreError(error, OperationType.CREATE, `${GATE_SCANS_COL}/${scanId}`);
    return false;
  }
}

export const guardScanService = {
  async verifyAndRecordQrScan(params: {
    rawQrText: string;
    guardUid: string;
    guardName: string;
  }): Promise<GuardVerificationOutcome> {
    const parsed = parseGatePassQrPayload(params.rawQrText);
    if (!parsed.valid) {
      return {
        result: 'REJECTED',
        reason: parsed.reason,
        requestId: 'INVALID_QR',
        scanRecordWritten: false,
      };
    }

    const { requestId, qrNonce } = parsed;

    // Sync server clock before checking expiry against passActivatedAt
    if (!hasSyncedServerClock() || isServerClockStale(60_000)) {
      await syncServerTimeOffset(true);
    }

    let pass: GatePassRequest | null = null;
    try {
      pass = await passService.getPassByIdForGuard(requestId);
    } catch (error) {
      logFirestoreError(error, OperationType.GET, `gatePassRequests/${requestId}`);
      const reason = 'Unable to verify pass record. Access denied or pass unavailable.';
      return {
        result: 'REJECTED',
        reason,
        requestId,
        scanRecordWritten: false,
      };
    }

    if (!pass) {
      return {
        result: 'REJECTED',
        reason: 'Gate pass record not found.',
        requestId,
        scanRecordWritten: false,
      };
    }

    if (!pass.qrNonce || !constantTimeHexEqual(pass.qrNonce, qrNonce)) {
      return {
        result: 'REJECTED',
        reason: 'Invalid QR security token. Do not allow.',
        requestId,
        scanRecordWritten: false,
      };
    }

    if (pass.status !== 'APPROVED_ACTIVE') {
      const reason =
        pass.status === 'EXPIRED'
          ? 'PASS EXPIRED'
          : pass.status === 'REJECTED_TG' || pass.status === 'REJECTED_HOD'
            ? 'Pass rejected'
            : 'Pass not approved';
      return {
        result: 'REJECTED',
        reason,
        requestId,
        scanRecordWritten: false,
      };
    }

    const nowMs = getEstimatedServerNow();
    const expiresAt =
      typeof pass.expiresAt === 'number' && pass.expiresAt > 0
        ? pass.expiresAt
        : typeof pass.passActivatedAt === 'number' && pass.passActivatedAt > 0
          ? pass.passActivatedAt + PASS_VALIDITY_MS
          : 0;

    if (!expiresAt || nowMs >= expiresAt) {
      return {
        result: 'REJECTED',
        reason: 'PASS EXPIRED',
        requestId,
        scanRecordWritten: false,
      };
    }

    const cacheKey = `${params.guardUid}:${requestId}`;
    const previousScanAt = sessionScanTimestamps.get(cacheKey);
    sessionScanTimestamps.set(cacheKey, nowMs);

    const scanRecordWritten = await writeGateScanRecord({
      requestId,
      guardUid: params.guardUid,
      guardName: params.guardName,
      result: 'VERIFIED',
      reason: 'Active gate pass verified',
    });

    if (scanRecordWritten) {
      cachedHodGateScans = null;
    }

    return {
      result: 'VERIFIED',
      reason: 'Active gate pass verified',
      requestId,
      pass,
      previousScanAt,
      scanRecordWritten,
    };
  },

  async fetchRecentGateScansForHOD(
    maxCount = 50,
    forceRefresh = false
  ): Promise<GateScanRecord[]> {
    if (!forceRefresh && cachedHodGateScans !== null) {
      return cachedHodGateScans;
    }

    const q = query(
      collection(db, GATE_SCANS_COL),
      orderBy('scannedAt', 'desc'),
      limit(Math.min(Math.max(maxCount, 1), 100))
    );

    try {
      const snapshot = await getDocs(q);
      const list: GateScanRecord[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          requestId: String(data.requestId || ''),
          guardUid: String(data.guardUid || ''),
          guardName: String(data.guardName || 'Security Guard'),
          result: data.result === 'VERIFIED' ? 'VERIFIED' : 'REJECTED',
          reason: String(data.reason || ''),
          scannedAt: timestampToMillis(data.scannedAt),
        };
      });
      list.sort((a, b) => b.scannedAt - a.scannedAt);
      cachedHodGateScans = list;
      return list;
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, GATE_SCANS_COL);
    }
  },
};
