import { UserRole } from '../../types';

export type SyncMessageType =
  | 'CACHE_INVALIDATE'
  | 'DATA_MUTATED'
  | 'SESSION_LOGOUT'
  | 'SESSION_LOGIN'
  | 'PREFS_UPDATED'
  | 'TAB_PING'
  | 'TAB_PONG';

export interface CrossTabSyncMessage {
  id: string;
  type: SyncMessageType;
  senderTabId: string;
  sentAt: number;
  domains?: string[];
  keys?: string[];
  uid?: string;
  role?: UserRole;
  prefKey?: string;
  entityId?: string;
}

type SyncMessageListener = (message: CrossTabSyncMessage) => void;

const CHANNEL_NAME = 'sistec_gatepass_sync';

function createTabId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return Array.from(bytes)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return `tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }
}

class CrossTabSyncCoordinator {
  private readonly tabId = createTabId();
  private channel: BroadcastChannel | null = null;
  private listeners = new Set<SyncMessageListener>();
  private knownSiblingTabs = new Map<string, number>();
  private initialized = false;

  private ensureChannel(): void {
    if (this.initialized) return;
    this.initialized = true;
    if (typeof BroadcastChannel === 'undefined') {
      return;
    }
    try {
      this.channel = new BroadcastChannel(CHANNEL_NAME);
      const handleMessage = (event: MessageEvent<CrossTabSyncMessage>) => {
        const msg = event?.data;
        if (!msg || typeof msg !== 'object' || msg.senderTabId === this.tabId) {
          return;
        }
        if (msg.type === 'TAB_PING') {
          this.knownSiblingTabs.set(msg.senderTabId, Date.now());
          this.post('TAB_PONG');
          return;
        }
        if (msg.type === 'TAB_PONG') {
          this.knownSiblingTabs.set(msg.senderTabId, Date.now());
          return;
        }
        this.listeners.forEach((cb) => {
          try {
            cb(msg);
          } catch {
            // Ignore subscriber errors
          }
        });
      };
      if (typeof this.channel.addEventListener === 'function') {
        this.channel.addEventListener('message', handleMessage as EventListener);
      } else {
        this.channel.onmessage = handleMessage;
      }
      this.post('TAB_PING');
    } catch {
      this.channel = null;
    }
  }

  getTabId(): string {
    return this.tabId;
  }

  isSupported(): boolean {
    return typeof BroadcastChannel !== 'undefined';
  }

  getEstimatedSiblingTabCount(): number {
    this.ensureChannel();
    const cutoff = Date.now() - 60_000;
    for (const [id, seenAt] of this.knownSiblingTabs.entries()) {
      if (seenAt < cutoff) {
        this.knownSiblingTabs.delete(id);
      }
    }
    return this.knownSiblingTabs.size;
  }

  post(
    type: SyncMessageType,
    payload: Omit<CrossTabSyncMessage, 'id' | 'type' | 'senderTabId' | 'sentAt'> = {}
  ): void {
    this.ensureChannel();
    if (!this.channel) return;
    const message: CrossTabSyncMessage = {
      id: `${this.tabId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      type,
      senderTabId: this.tabId,
      sentAt: Date.now(),
      ...payload,
    };
    try {
      this.channel.postMessage(message);
    } catch {
      // Ignore closed channel failures
    }
  }

  subscribe(listener: SyncMessageListener): () => void {
    this.ensureChannel();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    if (this.channel) {
      try {
        this.channel.close();
      } catch {
        // Ignore close errors
      }
      this.channel = null;
    }
    this.initialized = false;
    this.listeners.clear();
    this.knownSiblingTabs.clear();
  }
}

export const crossTabSyncService = new CrossTabSyncCoordinator();
