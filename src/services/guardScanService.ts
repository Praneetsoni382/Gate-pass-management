import {
  isBrowserOnline,
  logFirestoreError,
  OperationType,
} from '../firebase';
import { GatePassRequest, GateScanResult } from '../types';
import {
  constantTimeHexEqual,
  PASS_VALIDITY_MS,
  parseGatePassQrPayload,
  passService,
} from './passService';
import { requestDeduplicationService } from './cache';
import {
  getEstimatedServerNow,
  hasSyncedServerClock,
  isServerClockStale,
  syncServerTimeOffset,
} from '../utils/serverTime';

// Session-local memory of verified pass timestamps so re-scans display
// "Previously scanned at <time>" without requiring Firestore reads/writes.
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
      };
    }

    const { requestId, qrNonce } = parsed;

    if (!isBrowserOnline()) {
      return {
        result: 'REJECTED',
        reason:
          'Device is offline. Live server verification is required at the gate; cached passes cannot authorize exit.',
        requestId,
      };
    }

    const dedupeKey = `guardScan:${params.guardUid}:${requestId}:${qrNonce}`;
    return requestDeduplicationService.runDeduplicated(dedupeKey, async () => {
      // Sync server clock before checking expiry against passActivatedAt
      if (!hasSyncedServerClock() || isServerClockStale(60_000)) {
        await syncServerTimeOffset(true);
      }

      let pass: GatePassRequest | null = null;
      try {
        pass = await passService.getPassByIdForGuard(requestId);
      } catch (error) {
        logFirestoreError(error, OperationType.GET, `gatePassRequests/${requestId}`);
        const msg = error instanceof Error ? error.message : String(error || '');
        const reason = msg.includes('OFFLINE_GUARD_VERIFICATION_BLOCKED')
          ? 'Live server verification unavailable. Offline or cached passes cannot be verified at the gate.'
          : 'Unable to verify pass record. Access denied or pass unavailable.';
        return {
          result: 'REJECTED',
          reason,
          requestId,
        };
      }

      if (!pass) {
        return {
          result: 'REJECTED',
          reason: 'Gate pass record not found.',
          requestId,
        };
      }

      if (!pass.qrNonce || !constantTimeHexEqual(pass.qrNonce, qrNonce)) {
        return {
          result: 'REJECTED',
          reason: 'Invalid QR security token. Do not allow.',
          requestId,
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
        };
      }

      const cacheKey = `${params.guardUid}:${requestId}`;
      const previousScanAt = sessionScanTimestamps.get(cacheKey);
      sessionScanTimestamps.set(cacheKey, nowMs);

      return {
        result: 'VERIFIED',
        reason: 'Active gate pass verified',
        requestId,
        pass,
        previousScanAt,
      };
    });
  },
};
