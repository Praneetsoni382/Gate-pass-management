import { GatePassRequest, UserRole } from '../types';

export const DEFAULT_ALERT_INTERVAL_MS = 4000;
export const MIN_ALERT_INTERVAL_MS = 2000;
export const MAX_ALERT_INTERVAL_MS = 15000;
export const DEFAULT_ALERT_VOLUME = 0.65;
export const DEFAULT_SILENCE_DURATION_MS = 120_000;

const PREFS_DB_NAME = 'sistec_gatepass_sound_prefs';
const PREFS_STORE_NAME = 'preferences';
const PREFS_DB_VERSION = 1;

export interface SoundAlertPreferences {
  enabled: boolean;
  muted: boolean;
  volume: number;
  intervalMs: number;
}

export interface SoundPreferenceStore {
  load: (uid: string) => Promise<Partial<SoundAlertPreferences> | null>;
  save: (uid: string, prefs: SoundAlertPreferences) => Promise<void>;
}

export interface PendingRequestAlertSnapshot {
  sessionUid: string | null;
  sessionRole: UserRole | null;
  pendingRequestIds: string[];
  pendingCount: number;
  audioSupported: boolean;
  soundEnabled: boolean;
  audioUnlocked: boolean;
  muted: boolean;
  silencedUntil: number | null;
  isSilenced: boolean;
  isBeeping: boolean;
  volume: number;
  intervalMs: number;
  lastError: string | null;
  lastBeepAt: number | null;
}

export interface AudioParamLike {
  value: number;
  setValueAtTime?: (value: number, startTime: number) => void;
  linearRampToValueAtTime?: (value: number, endTime: number) => void;
  exponentialRampToValueAtTime?: (value: number, endTime: number) => void;
}

export interface OscillatorNodeLike {
  type: OscillatorType;
  frequency: AudioParamLike;
  onended: (() => void) | null;
  connect: (destination: unknown) => unknown;
  disconnect?: () => void;
  start: (when?: number) => void;
  stop: (when?: number) => void;
}

export interface GainNodeLike {
  gain: AudioParamLike;
  connect: (destination: unknown) => unknown;
  disconnect?: () => void;
}

export interface AudioContextLike {
  readonly state: AudioContextState | 'interrupted';
  readonly currentTime: number;
  readonly destination: unknown;
  createOscillator: () => OscillatorNodeLike;
  createGain: () => GainNodeLike;
  resume: () => Promise<void>;
  close?: () => Promise<void>;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface PendingRequestAlertDeps {
  createAudioContext?: () => AudioContextLike | null;
  preferenceStore?: SoundPreferenceStore | null;
  now?: () => number;
}

/**
 * Pure role-based check determining whether a gate pass request currently
 * requires action from the authenticated authority.
 *
 * - TG: Assigned to this TG AND status === 'PENDING_TG'
 * - HOD: Status === 'PENDING_HOD' (already approved by TG)
 * - STUDENT / unknown: Never triggers actionable authority alerts
 */
export function isRequestActionableForUser(
  request: GatePassRequest,
  role: UserRole | null | undefined,
  uid: string | null | undefined
): boolean {
  if (!uid || !role) return false;
  if (role === 'TG') {
    return request.tgUid === uid && request.status === 'PENDING_TG';
  }
  if (role === 'HOD') {
    return request.status === 'PENDING_HOD';
  }
  return false;
}

/**
 * Returns the deduplicated list of actionable request IDs for the current user.
 */
export function getActionablePendingRequestIds(
  requests: readonly GatePassRequest[],
  role: UserRole | null | undefined,
  uid: string | null | undefined
): string[] {
  if (!uid || (role !== 'TG' && role !== 'HOD')) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const req of requests) {
    if (!req?.id || seen.has(req.id)) continue;
    if (isRequestActionableForUser(req, role, uid)) {
      seen.add(req.id);
      result.push(req.id);
    }
  }
  return result;
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ALERT_VOLUME;
  return Math.min(1, Math.max(0, Number(value.toFixed(2))));
}

function clampInterval(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_ALERT_INTERVAL_MS;
  return Math.min(MAX_ALERT_INTERVAL_MS, Math.max(MIN_ALERT_INTERVAL_MS, Math.round(value)));
}

function defaultCreateAudioContext(): AudioContextLike | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: new () => AudioContextLike;
    webkitAudioContext?: new () => AudioContextLike;
  };
  const Ctor = win.AudioContext || win.webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

function isAudioApiSupportedInEnvironment(customFactory?: () => AudioContextLike | null): boolean {
  if (customFactory) return true;
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    AudioContext?: unknown;
    webkitAudioContext?: unknown;
  };
  return Boolean(win.AudioContext || win.webkitAudioContext);
}

function openPrefsDatabase(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(PREFS_DB_NAME, PREFS_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(PREFS_STORE_NAME)) {
          db.createObjectStore(PREFS_STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function createIndexedDbPreferenceStore(): SoundPreferenceStore {
  return {
    async load(uid: string): Promise<Partial<SoundAlertPreferences> | null> {
      const db = await openPrefsDatabase();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(PREFS_STORE_NAME, 'readonly');
          const store = tx.objectStore(PREFS_STORE_NAME);
          const req = store.get(`user:${uid}`);
          req.onsuccess = () => {
            const val = req.result as Partial<SoundAlertPreferences> | undefined;
            resolve(val ?? null);
          };
          req.onerror = () => resolve(null);
          tx.oncomplete = () => db.close();
          tx.onerror = () => db.close();
        } catch {
          db.close();
          resolve(null);
        }
      });
    },
    async save(uid: string, prefs: SoundAlertPreferences): Promise<void> {
      const db = await openPrefsDatabase();
      if (!db) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(PREFS_STORE_NAME, 'readwrite');
          const store = tx.objectStore(PREFS_STORE_NAME);
          store.put(prefs, `user:${uid}`);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            resolve();
          };
        } catch {
          db.close();
          resolve();
        }
      });
    },
  };
}

export class PendingRequestAlertService {
  private readonly createAudioContextFn: () => AudioContextLike | null;
  private readonly customCreateAudioContextProvided: boolean;
  private readonly preferenceStore: SoundPreferenceStore | null;
  private readonly nowFn: () => number;

  private sessionUid: string | null = null;
  private sessionRole: UserRole | null = null;
  private prefsMutatedThisSession = false;

  private audioContext: AudioContextLike | null = null;
  private audioStateListener: (() => void) | null = null;
  private audioSupported: boolean;
  private audioUnlocked = false;
  private unlockInFlight = false;

  private soundEnabled = false;
  private muted = false;
  private volume = DEFAULT_ALERT_VOLUME;
  private intervalMs = DEFAULT_ALERT_INTERVAL_MS;

  private pendingIds = new Set<string>();
  private beepTimerId: ReturnType<typeof setInterval> | null = null;
  private silenceTimerId: ReturnType<typeof setTimeout> | null = null;
  private silencedUntil: number | null = null;
  private lastError: string | null = null;
  private lastBeepAt: number | null = null;

  private listeners = new Set<(snapshot: PendingRequestAlertSnapshot) => void>();

  constructor(deps: PendingRequestAlertDeps = {}) {
    this.customCreateAudioContextProvided = Boolean(deps.createAudioContext);
    this.createAudioContextFn = deps.createAudioContext || defaultCreateAudioContext;
    this.preferenceStore =
      deps.preferenceStore !== undefined
        ? deps.preferenceStore
        : createIndexedDbPreferenceStore();
    this.nowFn = deps.now || (() => Date.now());
    this.audioSupported = isAudioApiSupportedInEnvironment(
      this.customCreateAudioContextProvided ? this.createAudioContextFn : undefined
    );
  }

  subscribe(listener: (snapshot: PendingRequestAlertSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): PendingRequestAlertSnapshot {
    const isSilenced = this.silencedUntil !== null && this.silencedUntil > this.nowFn();
    return {
      sessionUid: this.sessionUid,
      sessionRole: this.sessionRole,
      pendingRequestIds: Array.from(this.pendingIds),
      pendingCount: this.pendingIds.size,
      audioSupported: this.audioSupported,
      soundEnabled: this.soundEnabled,
      audioUnlocked: this.audioUnlocked,
      muted: this.muted,
      silencedUntil: isSilenced ? this.silencedUntil : null,
      isSilenced,
      isBeeping: this.beepTimerId !== null,
      volume: this.volume,
      intervalMs: this.intervalMs,
      lastError: this.lastError,
      lastBeepAt: this.lastBeepAt,
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      try {
        listener(snap);
      } catch {
        // Isolate subscriber UI errors from audio engine
      }
    }
  }

  private loadPreferencesAsync(uid: string): void {
    if (!this.preferenceStore) return;
    void Promise.resolve(this.preferenceStore.load(uid))
      .then((saved) => {
        if (!saved) return;
        if (this.sessionUid !== uid || this.prefsMutatedThisSession) return;
        this.soundEnabled = Boolean(saved.enabled);
        this.muted = Boolean(saved.muted);
        this.volume = clampVolume(saved.volume ?? DEFAULT_ALERT_VOLUME);
        this.intervalMs = clampInterval(saved.intervalMs ?? DEFAULT_ALERT_INTERVAL_MS);
        this.emit();
      })
      .catch(() => {
        // Ignore device preference read failures
      });
  }

  private savePreferences(): void {
    if (!this.preferenceStore || !this.sessionUid) return;
    if (this.sessionRole !== 'TG' && this.sessionRole !== 'HOD') return;
    const payload: SoundAlertPreferences = {
      enabled: this.soundEnabled,
      muted: this.muted,
      volume: this.volume,
      intervalMs: this.intervalMs,
    };
    void Promise.resolve(this.preferenceStore.save(this.sessionUid, payload)).catch(() => {
      // Ignore device preference write failures
    });
  }

  /**
   * Binds the engine to the current authenticated operational user.
   * Non-authority roles (e.g. STUDENT) or logged-out states reset active alerts cleanly.
   */
  configureSession(uid: string | null, role: UserRole | null): void {
    if (!uid || (role !== 'TG' && role !== 'HOD')) {
      if (this.sessionUid !== null || this.sessionRole !== null || this.pendingIds.size > 0) {
        this.cleanup();
      }
      return;
    }

    if (this.sessionUid === uid && this.sessionRole === role) {
      return;
    }

    this.stopBeepLoop();
    this.clearSilenceTimer();
    this.pendingIds.clear();
    this.closeAudioContext();
    this.lastError = null;
    this.lastBeepAt = null;

    this.sessionUid = uid;
    this.sessionRole = role;
    this.prefsMutatedThisSession = false;
    this.soundEnabled = false;
    this.muted = false;
    this.volume = DEFAULT_ALERT_VOLUME;
    this.intervalMs = DEFAULT_ALERT_INTERVAL_MS;
    this.audioUnlocked = false;
    this.audioSupported = isAudioApiSupportedInEnvironment(
      this.customCreateAudioContextProvided ? this.createAudioContextFn : undefined
    );

    this.loadPreferencesAsync(uid);
    this.emit();
  }

  /**
   * Synchronizes the centralized unresolved request set from existing Firestore snapshots.
   * Does not create Firestore reads/writes and avoids duplicate loops on repeated snapshots.
   */
  syncRequests(
    requests: readonly GatePassRequest[],
    role: UserRole | null,
    uid: string | null
  ): void {
    if (!uid || (role !== 'TG' && role !== 'HOD')) {
      if (this.sessionUid !== null || this.pendingIds.size > 0 || this.beepTimerId !== null) {
        this.cleanup();
      }
      return;
    }

    if (this.sessionUid !== uid || this.sessionRole !== role) {
      this.configureSession(uid, role);
    }

    const prevCount = this.pendingIds.size;
    const nextIds = getActionablePendingRequestIds(requests, role, uid);

    let changed = nextIds.length !== prevCount;
    if (!changed) {
      for (const id of nextIds) {
        if (!this.pendingIds.has(id)) {
          changed = true;
          break;
        }
      }
    }

    this.pendingIds = new Set(nextIds);
    const nextCount = this.pendingIds.size;

    if (nextCount === 0) {
      this.stopBeepLoop();
      this.clearSilenceTimer();
    } else {
      const transitionedFromZero = prevCount === 0 && nextCount > 0;
      this.reconcileLoop(transitionedFromZero);
    }

    if (changed || nextCount === 0) {
      this.emit();
    }
  }

  /**
   * Must be triggered by an explicit user gesture (e.g. clicking "ENABLE NOTIFICATION SOUND").
   * Initializes/resumes the single AudioContext, plays a short test beep,
   * persists user/device preference, and starts continuous monitoring if requests are pending.
   */
  async enableSound(): Promise<boolean> {
    if (this.sessionRole !== 'TG' && this.sessionRole !== 'HOD') {
      return false;
    }

    this.prefsMutatedThisSession = true;
    this.soundEnabled = true;
    this.muted = false;
    this.lastError = null;
    this.savePreferences();

    const ctx = this.ensureAudioContext();
    if (!ctx) {
      this.audioSupported = false;
      this.audioUnlocked = false;
      this.lastError =
        'Web Audio API is unavailable in this browser. Visual alerts and push notifications remain active.';
      this.emit();
      return false;
    }

    // Call resume() synchronously before any await so Safari/iOS & Chrome treat it as user-gesture initiated
    this.unlockInFlight = true;
    try {
      let resumePromise: Promise<void> | null = null;
      if (ctx.state !== 'running') {
        try {
          resumePromise = Promise.resolve(ctx.resume());
        } catch (err) {
          this.audioUnlocked = false;
          this.lastError =
            err instanceof Error
              ? `Browser blocked audio activation: ${err.message}`
              : 'Browser blocked audio playback.';
          this.emit();
          return false;
        }
      }

      if (resumePromise) {
        try {
          await resumePromise;
        } catch (err) {
          this.audioUnlocked = false;
          this.lastError =
            err instanceof Error
              ? `Unable to start notification audio: ${err.message}`
              : 'Browser blocked notification audio.';
          this.emit();
          return false;
        }
      }

      const currentState = this.audioContext?.state;
      if (currentState !== 'running') {
        this.audioUnlocked = false;
        this.lastError =
          'Browser audio context did not enter running state. Click Enable Notification Sound again.';
        this.emit();
        return false;
      }

      this.audioUnlocked = true;
      this.lastError = null;

      // Play a short confirmation test chime
      this.playNotificationChime('test');

      // Start continuous loop immediately if actionable requests are already pending
      this.reconcileLoop(false);
      this.emit();
      return true;
    } finally {
      this.unlockInFlight = false;
    }
  }

  /**
   * Unlocks a suspended AudioContext after page reload when the user already
   * enabled sound previously on this device and interacts anywhere on the page.
   */
  async tryAutoUnlockFromGesture(): Promise<boolean> {
    if (
      !this.soundEnabled ||
      this.audioUnlocked ||
      !this.audioSupported ||
      (this.sessionRole !== 'TG' && this.sessionRole !== 'HOD')
    ) {
      return false;
    }

    const ctx = this.ensureAudioContext();
    if (!ctx) {
      this.audioSupported = false;
      this.emit();
      return false;
    }

    this.unlockInFlight = true;
    try {
      if (ctx.state !== 'running') {
        await Promise.resolve(ctx.resume());
      }
      if (this.audioContext?.state !== 'running') {
        return false;
      }
      this.audioUnlocked = true;
      this.lastError = null;
      if (this.pendingIds.size > 0) {
        this.reconcileLoop(true);
      }
      this.emit();
      return true;
    } catch {
      return false;
    } finally {
      this.unlockInFlight = false;
    }
  }

  playTestBeep(): boolean {
    if (!this.soundEnabled || !this.audioUnlocked || !this.audioContext) {
      return false;
    }
    if (this.audioContext.state !== 'running') {
      this.audioUnlocked = false;
      this.stopBeepLoop();
      this.emit();
      return false;
    }
    const ok = this.playNotificationChime('test');
    this.emit();
    return ok;
  }

  setMuted(muted: boolean): void {
    this.prefsMutatedThisSession = true;
    this.muted = Boolean(muted);
    this.savePreferences();

    if (this.muted) {
      this.stopBeepLoop();
    } else if (this.soundEnabled) {
      if (this.audioContext && this.audioContext.state !== 'running') {
        void Promise.resolve(this.audioContext.resume())
          .then(() => {
            if (this.audioContext?.state === 'running') {
              this.audioUnlocked = true;
              this.lastError = null;
              this.reconcileLoop(true);
              this.emit();
            }
          })
          .catch(() => {
            this.audioUnlocked = false;
            this.emit();
          });
      } else {
        this.reconcileLoop(true);
      }
    }

    this.emit();
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  setVolume(volume: number): void {
    this.prefsMutatedThisSession = true;
    this.volume = clampVolume(volume);
    this.savePreferences();
    this.emit();
  }

  setIntervalMs(intervalMs: number): void {
    const clamped = clampInterval(intervalMs);
    if (clamped === this.intervalMs) return;
    this.prefsMutatedThisSession = true;
    this.intervalMs = clamped;
    this.savePreferences();

    if (this.beepTimerId !== null) {
      this.stopBeepLoop();
      this.reconcileLoop(false);
    }
    this.emit();
  }

  /**
   * Temporarily acknowledges/silences the audible alarm on this device without
   * approving, rejecting, or modifying any Firestore gate-pass request.
   * Automatically resumes beeping after durationMs if unresolved requests remain.
   */
  silenceTemporarily(durationMs: number = DEFAULT_SILENCE_DURATION_MS): void {
    if (this.pendingIds.size === 0) return;
    const safeDuration = Math.max(5_000, Math.round(durationMs));
    this.clearSilenceTimer();
    this.silencedUntil = this.nowFn() + safeDuration;
    this.stopBeepLoop();

    this.silenceTimerId = setTimeout(() => {
      this.silenceTimerId = null;
      this.silencedUntil = null;
      if (this.pendingIds.size > 0) {
        this.reconcileLoop(true);
      }
      this.emit();
    }, safeDuration);

    this.emit();
  }

  clearSilence(): void {
    if (this.silencedUntil === null && this.silenceTimerId === null) return;
    this.clearSilenceTimer();
    if (this.pendingIds.size > 0) {
      this.reconcileLoop(true);
    }
    this.emit();
  }

  /**
   * Re-checks AudioContext health when tab returns to foreground.
   */
  handleVisibilityChange(visible: boolean): void {
    if (!visible) return;
    if (
      this.soundEnabled &&
      this.audioContext &&
      this.audioContext.state !== 'running' &&
      this.audioContext.state !== 'closed'
    ) {
      void Promise.resolve(this.audioContext.resume())
        .then(() => {
          if (this.audioContext?.state === 'running') {
            this.audioUnlocked = true;
            this.lastError = null;
            this.reconcileLoop(false);
            this.emit();
          }
        })
        .catch(() => {
          this.audioUnlocked = false;
          this.stopBeepLoop();
          this.emit();
        });
    } else if (this.pendingIds.size > 0) {
      this.reconcileLoop(false);
      this.emit();
    }
  }

  /**
   * Releases all timers, unresolved request tracking, and Web Audio resources.
   * Called automatically on user logout or role change.
   */
  cleanup(): void {
    this.stopBeepLoop();
    this.clearSilenceTimer();
    this.pendingIds.clear();
    this.closeAudioContext();

    this.sessionUid = null;
    this.sessionRole = null;
    this.prefsMutatedThisSession = false;
    this.soundEnabled = false;
    this.muted = false;
    this.audioUnlocked = false;
    this.lastError = null;
    this.lastBeepAt = null;
    this.volume = DEFAULT_ALERT_VOLUME;
    this.intervalMs = DEFAULT_ALERT_INTERVAL_MS;

    this.emit();
  }

  private isCurrentlySilenced(): boolean {
    if (this.silencedUntil === null) return false;
    if (this.nowFn() >= this.silencedUntil) {
      this.clearSilenceTimer();
      return false;
    }
    return true;
  }

  private ensureAudioContext(): AudioContextLike | null {
    if (this.audioContext && this.audioContext.state !== 'closed') {
      return this.audioContext;
    }

    const ctx = this.createAudioContextFn();
    if (!ctx) {
      return null;
    }

    this.audioContext = ctx;
    if (typeof ctx.addEventListener === 'function') {
      const listener = () => {
        if (!this.audioContext) return;
        const running = this.audioContext.state === 'running';
        this.audioUnlocked = running;
        if (!running) {
          this.stopBeepLoop();
        } else if (!this.unlockInFlight && this.pendingIds.size > 0) {
          this.reconcileLoop(false);
        }
        this.emit();
      };
      this.audioStateListener = listener;
      try {
        ctx.addEventListener('statechange', listener);
      } catch {
        this.audioStateListener = null;
      }
    }

    return ctx;
  }

  private closeAudioContext(): void {
    const ctx = this.audioContext;
    if (!ctx) return;
    if (this.audioStateListener && typeof ctx.removeEventListener === 'function') {
      try {
        ctx.removeEventListener('statechange', this.audioStateListener);
      } catch {
        // Ignore cleanup errors
      }
    }
    this.audioStateListener = null;
    this.audioContext = null;

    if (ctx.state !== 'closed' && typeof ctx.close === 'function') {
      try {
        void Promise.resolve(ctx.close()).catch(() => {
          // Ignore close failures
        });
      } catch {
        // Ignore close failures
      }
    }
  }

  private reconcileLoop(playImmediateIfStarting: boolean): void {
    const canRun =
      (this.sessionRole === 'TG' || this.sessionRole === 'HOD') &&
      this.pendingIds.size > 0 &&
      this.soundEnabled &&
      !this.muted &&
      !this.isCurrentlySilenced() &&
      this.audioSupported &&
      this.audioUnlocked &&
      this.audioContext?.state === 'running';

    if (!canRun) {
      this.stopBeepLoop();
      return;
    }

    if (this.beepTimerId !== null) {
      // Single centralized loop is already active — never create duplicates
      return;
    }

    if (playImmediateIfStarting) {
      this.playNotificationChime('alert');
    }

    this.beepTimerId = setInterval(() => {
      if (
        this.pendingIds.size === 0 ||
        !this.soundEnabled ||
        this.muted ||
        this.isCurrentlySilenced()
      ) {
        this.stopBeepLoop();
        this.emit();
        return;
      }
      this.playNotificationChime('alert');
      this.emit();
    }, this.intervalMs);
  }

  private stopBeepLoop(): void {
    if (this.beepTimerId !== null) {
      clearInterval(this.beepTimerId);
      this.beepTimerId = null;
    }
  }

  private clearSilenceTimer(): void {
    if (this.silenceTimerId !== null) {
      clearTimeout(this.silenceTimerId);
      this.silenceTimerId = null;
    }
    this.silencedUntil = null;
  }

  private playNotificationChime(kind: 'alert' | 'test'): boolean {
    const ctx = this.audioContext;
    if (!ctx || ctx.state !== 'running') {
      this.audioUnlocked = false;
      this.stopBeepLoop();
      return false;
    }

    try {
      const baseTime = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
      const now = Math.max(0, baseTime) + 0.015;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      // Noticeable, pleasant dual-tone triangle chime (A5 -> D6 for alerts; G5 -> C6 for test)
      const firstFreq = kind === 'test' ? 783.99 : 880.0;
      const secondFreq = kind === 'test' ? 1046.5 : 1174.66;
      const toneSplit = 0.14;
      const totalDuration = 0.34;
      const peakGain = Math.max(0.03, Math.min(0.55, this.volume * 0.45));

      osc.type = 'triangle';
      if (typeof osc.frequency.setValueAtTime === 'function') {
        osc.frequency.setValueAtTime(firstFreq, now);
        osc.frequency.setValueAtTime(secondFreq, now + toneSplit);
      } else {
        osc.frequency.value = firstFreq;
      }

      // Smooth fade-in and exponential release envelope to prevent speaker clicks
      if (
        typeof gain.gain.setValueAtTime === 'function' &&
        typeof gain.gain.linearRampToValueAtTime === 'function' &&
        typeof gain.gain.exponentialRampToValueAtTime === 'function'
      ) {
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(peakGain, now + 0.02);
        gain.gain.setValueAtTime(peakGain, now + toneSplit);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + totalDuration);
      } else {
        gain.gain.value = peakGain;
      }

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.onended = () => {
        try {
          osc.disconnect?.();
          gain.disconnect?.();
        } catch {
          // Ignore node disconnection errors
        }
      };

      osc.start(now);
      osc.stop(now + totalDuration + 0.02);

      this.lastBeepAt = this.nowFn();
      this.lastError = null;
      return true;
    } catch (err) {
      this.lastError =
        err instanceof Error
          ? `Audio tone playback failed: ${err.message}`
          : 'Audio tone playback failed.';
      this.stopBeepLoop();
      return false;
    }
  }
}

export const pendingRequestAlertService = new PendingRequestAlertService();
