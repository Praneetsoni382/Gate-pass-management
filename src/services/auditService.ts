import { AuditEvent, UserRole, GatePassStatus } from '../types';

const AUDIT_STORAGE_KEY = 'sistec_audit_events';

export const auditService = {
  getAuditLogs(): AuditEvent[] {
    try {
      const data = localStorage.getItem(AUDIT_STORAGE_KEY);
      return data ? JSON.parse(data) : [];
    } catch {
      return [];
    }
  },

  logEvent(event: {
    requestId?: string;
    actorUid: string;
    actorRole: UserRole;
    actorName: string;
    action: AuditEvent['action'];
    fromStatus?: GatePassStatus | string;
    toStatus?: GatePassStatus | string;
    metadata?: Record<string, any>;
  }): AuditEvent {
    const newEvent: AuditEvent = {
      id: `audit_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      timestamp: Date.now(),
      ...event,
    };

    const logs = this.getAuditLogs();
    logs.unshift(newEvent);
    // Persist up to 500 events
    try {
      localStorage.setItem(AUDIT_STORAGE_KEY, JSON.stringify(logs.slice(0, 500)));
    } catch (e) {
      console.warn('Could not persist audit event to local storage', e);
    }

    return newEvent;
  }
};

