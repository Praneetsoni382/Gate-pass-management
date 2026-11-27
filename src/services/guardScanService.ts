import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Unsubscribe,
} from 'firebase/firestore';
import {
  db,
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

export function clearGuardScanSessionCache(): void {
  sessionScanTimestamps.clear();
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
      const scanRecordWritten = await writeGateScanRecord({
        requestId: 'INVALID_QR',
        guardUid: params.guardUid,
        guardName: params.guardName,
        result: 'REJECTED',
        reason: parsed.reason,
      });
      return {
        result: 'REJECTED',
        reason: parsed.reason,
        requestId: 'INVALID_QR',
        scanRecordWritten,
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
      const scanRecordWritten = await writeGateScanRecord({
        requestId,
        guardUid: params.guardUid,
        guardName: params.guardName,
        result: 'REJECTED',
        reason,
      });
      return {
        result: 'REJECTED',
        reason,
        requestId,
        scanRecordWritten,
      };
    }

    if (!pass) {
      const reason = 'Gate pass record not found.';
      const scanRecordWritten = await writeGateScanRecord({
        requestId,
        guardUid: params.guardUid,
        guardName: params.guardName,
        result: 'REJECTED',
        reason,
      });
      return {
        result: 'REJECTED',
        reason,
        requestId,
        scanRecordWritten,
      };
    }

    if (!pass.qrNonce || !constantTimeHexEqual(pass.qrNonce, qrNonce)) {
      const reason = 'Invalid QR security token. Do not allow.';
      const scanRecordWritten = await writeGateScanRecord({
        requestId,
        guardUid: params.guardUid,
        guardName: params.guardName,
        result: 'REJECTED',
        reason,
      });
      return {
        result: 'REJECTED',
        reason,
        requestId,
        scanRecordWritten,
      };
    }

    if (pass.status !== 'APPROVED_ACTIVE') {
      const reason =
        pass.status === 'EXPIRED'
          ? 'PASS EXPIRED'
          : pass.status === 'REJECTED_TG' || pass.status === 'REJECTED_HOD'
            ? 'Pass rejected'
            : 'Pass not approved';
      const scanRecordWritten = await writeGateScanRecord({
        requestId,
        guardUid: params.guardUid,
        guardName: params.guardName,
        result: 'REJECTED',
        reason,
      });
      return {
        result: 'REJECTED',
        reason,
        requestId,
        scanRecordWritten,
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
      const reason = 'PASS EXPIRED';
      const scanRecordWritten = await writeGateScanRecord({
        requestId,
        guardUid: params.guardUid,
        guardName: params.guardName,
        result: 'REJECTED',
        reason,
      });
      return {
        result: 'REJECTED',
        reason,
        requestId,
        scanRecordWritten,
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

    return {
      result: 'VERIFIED',
      reason: 'Active gate pass verified',
      requestId,
      pass,
      previousScanAt,
      scanRecordWritten,
    };
  },

  subscribeGateScansForHOD(callback: (scans: GateScanRecord[]) => void): Unsubscribe {
    const q = query(
      collection(db, GATE_SCANS_COL),
      orderBy('scannedAt', 'desc'),
      limit(150)
    );
    return onSnapshot(
      q,
      (snapshot) => {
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
        callback(list);
      },
      (error) => {
        logFirestoreError(error, OperationType.LIST, GATE_SCANS_COL);
      }
    );
  },
};
