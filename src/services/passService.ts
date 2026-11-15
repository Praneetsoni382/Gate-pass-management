import { GatePassRequest, GatePassStatus } from '../types';
import { auditService } from './auditService';

const PASSES_STORAGE_KEY = 'sistec_gate_passes';
const LOCKS_STORAGE_KEY = 'sistec_student_locks';

export const passService = {
  getRequests(): GatePassRequest[] {
    try {
      const data = localStorage.getItem(PASSES_STORAGE_KEY);
      if (!data) return [];
      const list: GatePassRequest[] = JSON.parse(data);

      // Auto-expire active passes where now >= expiresAt
      const now = Date.now();
      let changed = false;
      list.forEach(p => {
        if (p.status === 'APPROVED_ACTIVE' && p.expiresAt && now >= p.expiresAt) {
          p.status = 'EXPIRED';
          changed = true;
          // Release lock
          this.releaseLock(p.studentUid);
        }
      });

      if (changed) {
        localStorage.setItem(PASSES_STORAGE_KEY, JSON.stringify(list));
      }

      return list;
    } catch {
      return [];
    }
  },

  hasUnresolvedRequest(studentUid: string): boolean {
    const locks = this.getLocks();
    const lock = locks[studentUid];
    if (!lock) return false;

    // Check if the pass locked has actually expired
    const all = this.getRequests();
    const req = all.find(r => r.id === lock.requestId);
    if (!req) return false;

    if (req.status === 'PENDING_TG' || req.status === 'PENDING_HOD') {
      return true;
    }

    if (req.status === 'APPROVED_ACTIVE') {
      if (req.expiresAt && Date.now() < req.expiresAt) {
        return true;
      }
    }

    return false;
  },

  getLocks(): Record<string, { requestId: string; status: GatePassStatus; createdAt: number }> {
    try {
      const data = localStorage.getItem(LOCKS_STORAGE_KEY);
      return data ? JSON.parse(data) : {};
    } catch {
      return {};
    }
  },

  acquireLock(studentUid: string, requestId: string, status: GatePassStatus) {
    const locks = this.getLocks();
    locks[studentUid] = {
      requestId,
      status,
      createdAt: Date.now()
    };
    localStorage.setItem(LOCKS_STORAGE_KEY, JSON.stringify(locks));
  },

  releaseLock(studentUid: string) {
    const locks = this.getLocks();
    delete locks[studentUid];
    localStorage.setItem(LOCKS_STORAGE_KEY, JSON.stringify(locks));
  },

  /**
   * Submit new request with 1-unresolved-request rule enforcement
   */
  createRequest(data: {
    studentUid: string;
    studentName: string;
    studentLoginId: string;
    branch: string;
    academicBatch: string;
    parentContact: string;
    photoUrl: string;
    reason: string;
    tgUid: string;
    tgName: string;
  }): { success: boolean; request?: GatePassRequest; error?: string } {
    if (this.hasUnresolvedRequest(data.studentUid)) {
      return {
        success: false,
        error: 'You already have an unresolved request or an active gate pass. You cannot submit another request until it is resolved or expired.'
      };
    }

    const requests = this.getRequests();
    const timestamp = Date.now();
    const randomSuffix = Math.floor(10000 + Math.random() * 90000);
    const gatePassNo = `GP2025-${randomSuffix}`;

    const newRequest: GatePassRequest = {
      id: gatePassNo,
      gatePassNo,
      studentUid: data.studentUid,
      studentName: data.studentName,
      studentLoginId: data.studentLoginId,
      branch: data.branch,
      academicBatch: data.academicBatch,
      parentContact: data.parentContact,
      photoUrl: data.photoUrl,
      reason: data.reason,
      status: 'PENDING_TG',
      createdAt: timestamp,
      updatedAt: timestamp,
      tgUid: data.tgUid,
      tgName: data.tgName,
    };

    requests.unshift(newRequest);
    localStorage.setItem(PASSES_STORAGE_KEY, JSON.stringify(requests));

    // Acquire lock
    this.acquireLock(data.studentUid, newRequest.id, 'PENDING_TG');

    // Audit log
    auditService.logEvent({
      requestId: newRequest.id,
      actorUid: data.studentUid,
      actorRole: 'STUDENT',
      actorName: data.studentName,
      action: 'REQUEST_CREATED',
      toStatus: 'PENDING_TG',
      metadata: { reason: data.reason, assignedTg: data.tgName }
    });

    return { success: true, request: newRequest };
  },

  /**
   * TG Approval
   */
  tgApprove(requestId: string, tgUid: string, tgName: string): boolean {
    const requests = this.getRequests();
    const req = requests.find(r => r.id === requestId);
    if (!req || req.status !== 'PENDING_TG' || req.tgUid !== tgUid) return false;

    const timestamp = Date.now();
    req.status = 'PENDING_HOD';
    req.tgDecision = 'APPROVED';
    req.tgDecidedAt = timestamp;
    req.updatedAt = timestamp;

    localStorage.setItem(PASSES_STORAGE_KEY, JSON.stringify(requests));
    this.acquireLock(req.studentUid, req.id, 'PENDING_HOD');

    auditService.logEvent({
      requestId: req.id,
      actorUid: tgUid,
      actorRole: 'TG',
      actorName: tgName,
      action: 'TG_APPROVED',
      fromStatus: 'PENDING_TG',
      toStatus: 'PENDING_HOD',
      metadata: { studentName: req.studentName }
    });

    return true;
  },

  /**
   * TG Rejection
   */
  tgReject(requestId: string, tgUid: string, tgName: string, reason?: string): boolean {
    const requests = this.getRequests();
    const req = requests.find(r => r.id === requestId);
    if (!req || req.status !== 'PENDING_TG' || req.tgUid !== tgUid) return false;

    const timestamp = Date.now();
    req.status = 'REJECTED_TG';
    req.tgDecision = 'REJECTED';
    req.tgDecidedAt = timestamp;
    req.tgRejectionReason = reason || 'Not approved by Teacher Guardian';
    req.updatedAt = timestamp;

    localStorage.setItem(PASSES_STORAGE_KEY, JSON.stringify(requests));
    // Release lock so student can submit again
    this.releaseLock(req.studentUid);

    auditService.logEvent({
      requestId: req.id,
      actorUid: tgUid,
      actorRole: 'TG',
      actorName: tgName,
      action: 'TG_REJECTED',
      fromStatus: 'PENDING_TG',
      toStatus: 'REJECTED_TG',
      metadata: { rejectionReason: req.tgRejectionReason }
    });

    return true;
  },

  /**
   * HOD Final Approval: strictly 30 minutes validity
   */
  hodApprove(requestId: string, hodUid: string, hodName: string): boolean {
    const requests = this.getRequests();
    const req = requests.find(r => r.id === requestId);
    if (!req || req.status !== 'PENDING_HOD') return false;

    const timestamp = Date.now();
    const validityMs = 30 * 60 * 1000; // EXACTLY 30 MINUTES
    const expiresAt = timestamp + validityMs;

    req.status = 'APPROVED_ACTIVE';
    req.hodDecision = 'APPROVED';
    req.hodUid = hodUid;
    req.hodName = hodName;
    req.hodDecidedAt = timestamp;
    req.passActivatedAt = timestamp;
    req.expiresAt = expiresAt;
    req.updatedAt = timestamp;

    localStorage.setItem(PASSES_STORAGE_KEY, JSON.stringify(requests));
    this.acquireLock(req.studentUid, req.id, 'APPROVED_ACTIVE');

    auditService.logEvent({
      requestId: req.id,
      actorUid: hodUid,
      actorRole: 'HOD',
      actorName: hodName,
      action: 'HOD_APPROVED',
      fromStatus: 'PENDING_HOD',
      toStatus: 'APPROVED_ACTIVE',
      metadata: { expiresAt, studentName: req.studentName }
    });

    return true;
  },

  /**
   * HOD Rejection
   */
  hodReject(requestId: string, hodUid: string, hodName: string, reason?: string): boolean {
    const requests = this.getRequests();
    const req = requests.find(r => r.id === requestId);
    if (!req || req.status !== 'PENDING_HOD') return false;

    const timestamp = Date.now();
    req.status = 'REJECTED_HOD';
    req.hodDecision = 'REJECTED';
    req.hodUid = hodUid;
    req.hodName = hodName;
    req.hodDecidedAt = timestamp;
    req.hodRejectionReason = reason || 'Not approved by HOD';
    req.updatedAt = timestamp;

    localStorage.setItem(PASSES_STORAGE_KEY, JSON.stringify(requests));
    this.releaseLock(req.studentUid);

    auditService.logEvent({
      requestId: req.id,
      actorUid: hodUid,
      actorRole: 'HOD',
      actorName: hodName,
      action: 'HOD_REJECTED',
      fromStatus: 'PENDING_HOD',
      toStatus: 'REJECTED_HOD',
      metadata: { rejectionReason: req.hodRejectionReason }
    });

    return true;
  }
};

