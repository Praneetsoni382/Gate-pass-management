import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AudioContextLike,
  DEFAULT_ALERT_INTERVAL_MS,
  GainNodeLike,
  getActionablePendingRequestIds,
  isRequestActionableForUser,
  OscillatorNodeLike,
  PendingRequestAlertService,
  SoundAlertPreferences,
  SoundPreferenceStore,
} from '../src/services/pendingRequestAlertService';
import { GatePassRequest } from '../src/types';

function makeRequest(overrides: Partial<GatePassRequest> = {}): GatePassRequest {
  const now = 1_750_000_000_000;
  return {
    id: 'GP2026-0001',
    gatePassNo: 'GP2026-0001',
    studentUid: 'stu_1',
    studentName: 'Aarav Patel',
    studentLoginId: 'aarav@sistec.com',
    branch: 'CSE',
    academicBatch: '2025-29',
    parentContact: '9876543210',
    reason: 'Medical appointment',
    status: 'PENDING_TG',
    tgUid: 'tg_1',
    tgName: 'Prof. Sharma',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

class FakeAudioContext implements AudioContextLike {
  state: AudioContextState | 'interrupted' = 'suspended';
  currentTime = 10;
  destination = { type: 'destination' };
  oscillatorCount = 0;
  resumeCount = 0;
  closeCount = 0;
  shouldRejectResume = false;
  private listeners = new Set<() => void>();

  createOscillator(): OscillatorNodeLike {
    this.oscillatorCount += 1;
    const osc: OscillatorNodeLike = {
      type: 'sine',
      frequency: {
        value: 440,
        setValueAtTime: vi.fn(),
      },
      onended: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(() => {
        osc.onended?.();
      }),
    };
    return osc;
  }

  createGain(): GainNodeLike {
    return {
      gain: {
        value: 0,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
  }

  async resume(): Promise<void> {
    this.resumeCount += 1;
    if (this.shouldRejectResume) {
      throw new Error('NotAllowedError: play() failed because user did not interact');
    }
    this.state = 'running';
    for (const listener of this.listeners) listener();
  }

  async close(): Promise<void> {
    this.closeCount += 1;
    this.state = 'closed';
  }

  addEventListener(_type: string, listener: () => void): void {
    this.listeners.add(listener);
  }

  removeEventListener(_type: string, listener: () => void): void {
    this.listeners.delete(listener);
  }
}

function createMemoryPreferenceStore(): {
  store: SoundPreferenceStore;
  map: Map<string, SoundAlertPreferences>;
} {
  const map = new Map<string, SoundAlertPreferences>();
  return {
    map,
    store: {
      load: async (uid: string) => map.get(uid) ?? null,
      save: async (uid: string, prefs: SoundAlertPreferences) => {
        map.set(uid, prefs);
      },
    },
  };
}

describe('Continuous Audible Pending Request Alert Service', () => {
  let audioContexts: FakeAudioContext[];
  let prefMemory: ReturnType<typeof createMemoryPreferenceStore>;
  let service: PendingRequestAlertService;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-04-01T10:00:00.000Z'));
    audioContexts = [];
    prefMemory = createMemoryPreferenceStore();
    service = new PendingRequestAlertService({
      createAudioContext: () => {
        const ctx = new FakeAudioContext();
        audioContexts.push(ctx);
        return ctx;
      },
      preferenceStore: prefMemory.store,
      now: () => Date.now(),
    });
  });

  afterEach(() => {
    service.cleanup();
    vi.useRealTimers();
  });

  it('filters actionable requests strictly by role and assigned TG', () => {
    const reqForTg1 = makeRequest({ id: 'r1', tgUid: 'tg_1', status: 'PENDING_TG' });
    const reqForTg2 = makeRequest({ id: 'r2', tgUid: 'tg_2', status: 'PENDING_TG' });
    const reqForHod = makeRequest({ id: 'r3', tgUid: 'tg_1', status: 'PENDING_HOD' });
    const reqActive = makeRequest({ id: 'r4', tgUid: 'tg_1', status: 'APPROVED_ACTIVE' });
    const list = [reqForTg1, reqForTg2, reqForHod, reqActive];

    expect(getActionablePendingRequestIds(list, 'TG', 'tg_1')).toEqual(['r1']);
    expect(getActionablePendingRequestIds(list, 'TG', 'tg_2')).toEqual(['r2']);
    expect(getActionablePendingRequestIds(list, 'HOD', 'hod_1')).toEqual(['r3']);
    expect(getActionablePendingRequestIds(list, 'STUDENT', 'stu_1')).toEqual([]);
    expect(isRequestActionableForUser(reqForHod, 'TG', 'tg_1')).toBe(false);
  });

  it('Scenario A: Student submits -> assigned TG beeps continuously, unassigned TG does not', async () => {
    // Assigned TG opens dashboard and clicks ENABLE NOTIFICATION SOUND
    service.configureSession('tg_1', 'TG');
    const unlocked = await service.enableSound();
    expect(unlocked).toBe(true);
    expect(audioContexts).toHaveLength(1);
    expect(audioContexts[0].oscillatorCount).toBe(1); // test chime

    // Student submits request assigned to tg_1
    const pendingReq = makeRequest({ id: 'req_1', tgUid: 'tg_1', status: 'PENDING_TG' });
    service.syncRequests([pendingReq], 'TG', 'tg_1');

    // Immediate chime on 0 -> 1 transition
    expect(service.getSnapshot().pendingCount).toBe(1);
    expect(service.getSnapshot().isBeeping).toBe(true);
    expect(audioContexts[0].oscillatorCount).toBe(2);

    // Continuous beeping at configured 4s interval
    vi.advanceTimersByTime(DEFAULT_ALERT_INTERVAL_MS);
    expect(audioContexts[0].oscillatorCount).toBe(3);

    vi.advanceTimersByTime(DEFAULT_ALERT_INTERVAL_MS * 2);
    expect(audioContexts[0].oscillatorCount).toBe(5);

    // Unassigned TG (tg_2) receives the same snapshot in a separate service instance -> 0 actionable, no beep
    const otherTgService = new PendingRequestAlertService({
      createAudioContext: () => {
        const ctx = new FakeAudioContext();
        audioContexts.push(ctx);
        return ctx;
      },
      preferenceStore: prefMemory.store,
    });
    otherTgService.configureSession('tg_2', 'TG');
    await otherTgService.enableSound();
    otherTgService.syncRequests([pendingReq], 'TG', 'tg_2');
    expect(otherTgService.getSnapshot().pendingCount).toBe(0);
    expect(otherTgService.getSnapshot().isBeeping).toBe(false);
    vi.advanceTimersByTime(DEFAULT_ALERT_INTERVAL_MS * 3);
    expect(audioContexts[1].oscillatorCount).toBe(1); // only initial test chime
    otherTgService.cleanup();
  });

  it('Scenario B: TG approval stops TG alert and starts HOD alert until HOD approves/rejects', async () => {
    const tgService = service;
    const hodAudioContexts: FakeAudioContext[] = [];
    const hodService = new PendingRequestAlertService({
      createAudioContext: () => {
        const ctx = new FakeAudioContext();
        hodAudioContexts.push(ctx);
        return ctx;
      },
      preferenceStore: createMemoryPreferenceStore().store,
    });

    tgService.configureSession('tg_1', 'TG');
    await tgService.enableSound();

    hodService.configureSession('hod_1', 'HOD');
    await hodService.enableSound();

    const submitted = makeRequest({ id: 'req_flow', tgUid: 'tg_1', status: 'PENDING_TG' });
    tgService.syncRequests([submitted], 'TG', 'tg_1');
    hodService.syncRequests([submitted], 'HOD', 'hod_1');

    expect(tgService.getSnapshot().isBeeping).toBe(true);
    expect(hodService.getSnapshot().isBeeping).toBe(false);
    expect(hodAudioContexts[0].oscillatorCount).toBe(1); // only test chime

    // TG approves -> status becomes PENDING_HOD
    const afterTgApprove = makeRequest({
      ...submitted,
      status: 'PENDING_HOD',
      tgDecision: 'APPROVED',
    });
    tgService.syncRequests([afterTgApprove], 'TG', 'tg_1');
    hodService.syncRequests([afterTgApprove], 'HOD', 'hod_1');

    expect(tgService.getSnapshot().pendingCount).toBe(0);
    expect(tgService.getSnapshot().isBeeping).toBe(false);

    expect(hodService.getSnapshot().pendingCount).toBe(1);
    expect(hodService.getSnapshot().isBeeping).toBe(true);
    expect(hodAudioContexts[0].oscillatorCount).toBe(2); // immediate alert chime

    const tgCountAtStop = audioContexts[0].oscillatorCount;
    vi.advanceTimersByTime(DEFAULT_ALERT_INTERVAL_MS * 2);
    expect(audioContexts[0].oscillatorCount).toBe(tgCountAtStop); // TG stayed silent
    expect(hodAudioContexts[0].oscillatorCount).toBe(4); // HOD continued beeping

    // HOD approves -> status becomes APPROVED_ACTIVE -> HOD stops immediately
    const afterHodApprove = makeRequest({
      ...afterTgApprove,
      status: 'APPROVED_ACTIVE',
      hodDecision: 'APPROVED',
    });
    hodService.syncRequests([afterHodApprove], 'HOD', 'hod_1');
    expect(hodService.getSnapshot().pendingCount).toBe(0);
    expect(hodService.getSnapshot().isBeeping).toBe(false);

    const hodCountAtStop = hodAudioContexts[0].oscillatorCount;
    vi.advanceTimersByTime(DEFAULT_ALERT_INTERVAL_MS * 3);
    expect(hodAudioContexts[0].oscillatorCount).toBe(hodCountAtStop);

    hodService.cleanup();
  });

  it('stops TG and HOD alerts on rejection or expiration', async () => {
    service.configureSession('tg_1', 'TG');
    await service.enableSound();

    const r1 = makeRequest({ id: 'r1', tgUid: 'tg_1', status: 'PENDING_TG' });
    service.syncRequests([r1], 'TG', 'tg_1');
    expect(service.getSnapshot().isBeeping).toBe(true);

    // TG rejects
    service.syncRequests([{ ...r1, status: 'REJECTED_TG' }], 'TG', 'tg_1');
    expect(service.getSnapshot().isBeeping).toBe(false);

    // Switch to HOD rejecting
    service.configureSession('hod_1', 'HOD');
    await service.enableSound();
    service.syncRequests([{ ...r1, status: 'PENDING_HOD' }], 'HOD', 'hod_1');
    expect(service.getSnapshot().isBeeping).toBe(true);
    service.syncRequests([{ ...r1, status: 'REJECTED_HOD' }], 'HOD', 'hod_1');
    expect(service.getSnapshot().isBeeping).toBe(false);
  });

  it('handles multiple pending requests (3 -> 2 -> 0) with ONE single centralized beep loop and no duplicate timers on repeated snapshots', async () => {
    service.configureSession('tg_1', 'TG');
    await service.enableSound();
    const oscBefore = audioContexts[0].oscillatorCount;

    const r1 = makeRequest({ id: 'r1', tgUid: 'tg_1', status: 'PENDING_TG' });
    const r2 = makeRequest({ id: 'r2', tgUid: 'tg_1', status: 'PENDING_TG' });
    const r3 = makeRequest({ id: 'r3', tgUid: 'tg_1', status: 'PENDING_TG' });

    // 3 pending requests arrive
    service.syncRequests([r1, r2, r3], 'TG', 'tg_1');
    expect(service.getSnapshot().pendingCount).toBe(3);
    expect(service.getSnapshot().isBeeping).toBe(true);
    expect(audioContexts[0].oscillatorCount).toBe(oscBefore + 1);

    // Repeated identical or updated Firestore snapshots must NOT spawn duplicate loops or AudioContexts
    service.syncRequests([r1, r2, r3], 'TG', 'tg_1');
    service.syncRequests([r1, r2, r3], 'TG', 'tg_1');
    expect(audioContexts).toHaveLength(1);

    // One 4s interval should emit strictly 1 beep (not 3)
    vi.advanceTimersByTime(DEFAULT_ALERT_INTERVAL_MS);
    expect(audioContexts[0].oscillatorCount).toBe(oscBefore + 2);

    // Resolve 1 of 3 -> 2 remain -> beep continues
    service.syncRequests(
      [{ ...r1, status: 'PENDING_HOD' }, r2, r3],
      'TG',
      'tg_1'
    );
    expect(service.getSnapshot().pendingCount).toBe(2);
    expect(service.getSnapshot().isBeeping).toBe(true);

    vi.advanceTimersByTime(DEFAULT_ALERT_INTERVAL_MS);
    expect(audioContexts[0].oscillatorCount).toBe(oscBefore + 3);

    // Resolve remaining 2 -> 0 remain -> beep stops automatically
    service.syncRequests(
      [
        { ...r1, status: 'PENDING_HOD' },
        { ...r2, status: 'PENDING_HOD' },
        { ...r3, status: 'REJECTED_TG' },
      ],
      'TG',
      'tg_1'
    );
    expect(service.getSnapshot().pendingCount).toBe(0);
    expect(service.getSnapshot().isBeeping).toBe(false);

    const oscFinal = audioContexts[0].oscillatorCount;
    vi.advanceTimersByTime(DEFAULT_ALERT_INTERVAL_MS * 3);
    expect(audioContexts[0].oscillatorCount).toBe(oscFinal);
  });

  it('detects pre-existing pending requests on initial dashboard load and starts beeping once user clicks Enable Sound', async () => {
    const r1 = makeRequest({ id: 'pre_1', tgUid: 'tg_1', status: 'PENDING_TG' });
    const r2 = makeRequest({ id: 'pre_2', tgUid: 'tg_1', status: 'PENDING_TG' });

    service.syncRequests([r1, r2], 'TG', 'tg_1');
    expect(service.getSnapshot().pendingCount).toBe(2);
    expect(service.getSnapshot().isBeeping).toBe(false);
    expect(audioContexts).toHaveLength(0);

    // User clicks ENABLE NOTIFICATION SOUND
    const ok = await service.enableSound();
    expect(ok).toBe(true);
    expect(service.getSnapshot().isBeeping).toBe(true);
    expect(audioContexts[0].oscillatorCount).toBe(1); // test chime

    vi.advanceTimersByTime(DEFAULT_ALERT_INTERVAL_MS);
    expect(audioContexts[0].oscillatorCount).toBe(2); // continuous interval running
  });

  it('supports mute/unmute, temporary silence auto-resume without altering requests, and per-user preference persistence', async () => {
    service.configureSession('hod_1', 'HOD');
    await service.enableSound();

    const r1 = makeRequest({ id: 'hod_r1', status: 'PENDING_HOD' });
    service.syncRequests([r1], 'HOD', 'hod_1');
    expect(service.getSnapshot().isBeeping).toBe(true);

    // Mute pauses beeps
    service.toggleMute();
    expect(service.getSnapshot().muted).toBe(true);
    expect(service.getSnapshot().isBeeping).toBe(false);
    const countWhenMuted = audioContexts[0].oscillatorCount;
    vi.advanceTimersByTime(DEFAULT_ALERT_INTERVAL_MS * 2);
    expect(audioContexts[0].oscillatorCount).toBe(countWhenMuted);

    // Unmute resumes immediately if request is still pending
    service.toggleMute();
    expect(service.getSnapshot().muted).toBe(false);
    expect(service.getSnapshot().isBeeping).toBe(true);
    expect(audioContexts[0].oscillatorCount).toBe(countWhenMuted + 1);

    // Temporary silence pauses alarm for 10s, then auto-resumes because request is still pending
    service.silenceTemporarily(10_000);
    expect(service.getSnapshot().isSilenced).toBe(true);
    expect(service.getSnapshot().isBeeping).toBe(false);
    expect(r1.status).toBe('PENDING_HOD'); // Never mutates request

    const countDuringSilence = audioContexts[0].oscillatorCount;
    vi.advanceTimersByTime(8_000);
    expect(audioContexts[0].oscillatorCount).toBe(countDuringSilence);

    // Crosses 10s -> resumes automatically
    vi.advanceTimersByTime(2_000);
    expect(service.getSnapshot().isSilenced).toBe(false);
    expect(service.getSnapshot().isBeeping).toBe(true);
    expect(audioContexts[0].oscillatorCount).toBe(countDuringSilence + 1);

    // Preference persisted per user (without storing pending requests)
    service.setVolume(0.8);
    const savedPrefs = prefMemory.map.get('hod_1');
    expect(savedPrefs).toBeDefined();
    expect(savedPrefs).toMatchObject({
      enabled: true,
      muted: false,
      volume: 0.8,
    });
    expect(JSON.stringify(savedPrefs)).not.toContain('hod_r1');
  });

  it('cleans up timers and AudioContext on logout and handles browser audio errors gracefully', async () => {
    service.configureSession('tg_1', 'TG');
    await service.enableSound();
    service.syncRequests([makeRequest({ id: 'r1', tgUid: 'tg_1', status: 'PENDING_TG' })], 'TG', 'tg_1');
    expect(service.getSnapshot().isBeeping).toBe(true);

    // Logout cleanup
    service.cleanup();
    expect(service.getSnapshot().pendingCount).toBe(0);
    expect(service.getSnapshot().isBeeping).toBe(false);
    expect(service.getSnapshot().sessionUid).toBeNull();
    expect(audioContexts[0].closeCount).toBe(1);

    // AudioContext blocked error handling
    const blockedService = new PendingRequestAlertService({
      createAudioContext: () => {
        const ctx = new FakeAudioContext();
        ctx.shouldRejectResume = true;
        return ctx;
      },
      preferenceStore: createMemoryPreferenceStore().store,
    });
    blockedService.configureSession('tg_1', 'TG');
    const result = await blockedService.enableSound();
    expect(result).toBe(false);
    expect(blockedService.getSnapshot().audioUnlocked).toBe(false);
    expect(blockedService.getSnapshot().lastError).toMatch(/Unable to start notification audio/i);
    blockedService.cleanup();

    // Unsupported Web Audio API handling
    const unsupportedService = new PendingRequestAlertService({
      createAudioContext: () => null,
      preferenceStore: createMemoryPreferenceStore().store,
    });
    unsupportedService.configureSession('hod_1', 'HOD');
    const unsupportedOk = await unsupportedService.enableSound();
    expect(unsupportedOk).toBe(false);
    expect(unsupportedService.getSnapshot().audioSupported).toBe(false);
    expect(unsupportedService.getSnapshot().lastError).toMatch(/unavailable/i);
    unsupportedService.cleanup();
  });

  it('automatically unlocks suspended audio on first user gesture after reload when sound was previously enabled', async () => {
    await prefMemory.store.save('tg_reload', {
      enabled: true,
      muted: false,
      volume: 0.75,
      intervalMs: DEFAULT_ALERT_INTERVAL_MS,
    });

    service.configureSession('tg_reload', 'TG');
    await Promise.resolve(); // allow async preference load
    service.syncRequests(
      [makeRequest({ id: 'reload_req', tgUid: 'tg_reload', status: 'PENDING_TG' })],
      'TG',
      'tg_reload'
    );

    expect(service.getSnapshot().soundEnabled).toBe(true);
    expect(service.getSnapshot().audioUnlocked).toBe(false);
    expect(service.getSnapshot().isBeeping).toBe(false);

    const unlocked = await service.tryAutoUnlockFromGesture();
    expect(unlocked).toBe(true);
    expect(service.getSnapshot().audioUnlocked).toBe(true);
    expect(service.getSnapshot().isBeeping).toBe(true);
    expect(audioContexts[0].oscillatorCount).toBe(1);

    vi.advanceTimersByTime(DEFAULT_ALERT_INTERVAL_MS);
    expect(audioContexts[0].oscillatorCount).toBe(2);
  });
});
