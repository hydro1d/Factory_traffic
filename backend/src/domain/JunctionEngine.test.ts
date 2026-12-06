import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  ALL_RED_SIGNALS,
  JunctionEngine,
  JunctionTimerCoordinator,
  signalsForPhase,
} from './JunctionEngine.js';
import { calculatePhaseScore, STARVATION_BOOST, VEHICLE_PRIORITY_WEIGHTS } from './scheduler.js';
import { DomainConflictError, DomainInvariantError, TelemetryEvent } from './types.js';

function makeEvent(overrides: Partial<TelemetryEvent> = {}): TelemetryEvent {
  return {
    event_id: overrides.event_id ?? 'evt-1',
    junction_id: overrides.junction_id ?? 'JUNCTION_A',
    event_type: overrides.event_type ?? 'VEHICLE_ARRIVED',
    direction: overrides.direction ?? 'EAST_WEST',
    vehicle_id: overrides.vehicle_id ?? 'veh-1',
    vehicle_type: overrides.vehicle_type ?? 'TRUCK',
    sequence_no: overrides.sequence_no ?? 1,
    timestamp: overrides.timestamp ?? 1000,
  };
}

describe('Scheduler deterministic scoring', () => {
  it('computes queue size + vehicle weights + wait*2 + starvation boost (>45s)', () => {
    const queue = [
      { vehicle_id: 'v1', vehicle_type: 'TRUCK' as const, arrived_at: 0 },
      { vehicle_id: 'v2', vehicle_type: 'FORKLIFT' as const, arrived_at: 1000 },
    ];

    const normal = calculatePhaseScore('EAST_WEST', queue, 10, 45);
    expect(normal.queueSize).toBe(2);
    expect(normal.priorityWeight).toBe(
      VEHICLE_PRIORITY_WEIGHTS.TRUCK + VEHICLE_PRIORITY_WEIGHTS.FORKLIFT,
    );
    expect(normal.waitScore).toBe(20);
    expect(normal.starvationBoost).toBe(0);
    expect(normal.total).toBe(2 + 50 + 20);

    const starved = calculatePhaseScore('EAST_WEST', queue, 46, 45);
    expect(starved.starvationBoost).toBe(STARVATION_BOOST);
    expect(starved.total).toBe(2 + 50 + 92 + STARVATION_BOOST);
  });

  it('starvation protection forces switch even when active phase has steady truck traffic', () => {
    const engine = new JunctionEngine({ minGreenMs: 3000, starvationThresholdSec: 45 });
    let state = engine.createInitialState('JUNCTION_A', 'Junction A', 0);

    // NS has 2 trucks, EW has 1 employee vehicle that arrived at t=0.
    state = engine.applyTelemetryEvent(
      state,
      makeEvent({ event_id: 'e1', direction: 'NORTH_SOUTH', vehicle_id: 't1', vehicle_type: 'TRUCK', sequence_no: 1 }),
      100,
    ).state;
    state = engine.applyTelemetryEvent(
      state,
      makeEvent({ event_id: 'e2', direction: 'NORTH_SOUTH', vehicle_id: 't2', vehicle_type: 'TRUCK', sequence_no: 2 }),
      200,
    ).state;
    state = engine.applyTelemetryEvent(
      state,
      makeEvent({
        event_id: 'e3',
        direction: 'EAST_WEST',
        vehicle_id: 'emp1',
        vehicle_type: 'EMPLOYEE_VEHICLE',
        sequence_no: 3,
        timestamp: 500,
      }),
      500,
    ).state;

    // At t=10s, NS still holds GREEN because 2 trucks (62) > 1 employee (11 + 19 = 30).
    expect(engine.evaluateScheduler(state, 10_000)).toBeNull();

    // At t=47s (>45s wait), EW starvation boost (+200) triggers switch via YELLOW.
    const switchResult = engine.evaluateScheduler(state, 47_000);
    expect(switchResult).not.toBeNull();
    expect(switchResult!.state.lightColor).toBe('YELLOW');
    expect(switchResult!.state.pendingTargetPhase).toBe('EAST_WEST');
  });
});

describe('JunctionEngine Hard Safety Invariants', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('Invariant 1: rejects simultaneous GREEN on NORTH_SOUTH and EAST_WEST', () => {
    const engine = new JunctionEngine();
    expect(() =>
      engine.assertSignalPairSafe({ NORTH_SOUTH: 'GREEN', EAST_WEST: 'GREEN' }),
    ).toThrow(DomainInvariantError);

    expect(() =>
      engine.assertSignalPairSafe({ NORTH_SOUTH: 'GREEN', EAST_WEST: 'YELLOW' }),
    ).toThrow(DomainInvariantError);
  });

  it('Invariant 2: forbids direct GREEN -> GREEN transitions without YELLOW -> ALL_RED', () => {
    const engine = new JunctionEngine();
    const state = engine.createInitialState('JUNCTION_A', 'Junction A', 0);

    expect(() =>
      engine.applyDirectSignalUpdate(state, signalsForPhase('EAST_WEST', 'GREEN')),
    ).toThrow(DomainInvariantError);
  });

  it('Invariant 2: steps strictly through GREEN -> YELLOW (5s) -> ALL_RED (2s) -> GREEN with generation timers', () => {
    const engine = new JunctionEngine({ yellowDurationMs: 5000, allRedDurationMs: 2000 });
    const timers = new JunctionTimerCoordinator();
    let state = engine.createInitialState('JUNCTION_A', 'Junction A', 0);

    const runScheduled = (result: ReturnType<typeof engine.applyCommand>) => {
      state = result.state;
      for (const t of result.scheduledTimers) {
        timers.schedule(state.id, t, (fired) => {
          const now = Date.now();
          const adv =
            fired.kind === 'CLEARANCE_STEP'
              ? engine.advanceTransition(state, fired.generation, now)
              : engine.expireManualOverride(state, fired.generation, now);
          if (adv) runScheduled(adv);
        });
      }
    };

    const cmdRes = engine.applyCommand(
      state,
      { command: 'MANUAL_GREEN_REQUEST', direction: 'EAST_WEST' },
      0,
    );
    runScheduled(cmdRes);

    expect(state.lightColor).toBe('YELLOW');
    expect(state.desired_signals).toEqual({ NORTH_SOUTH: 'YELLOW', EAST_WEST: 'RED' });

    // Before 5s elapsed, still YELLOW.
    vi.advanceTimersByTime(4999);
    expect(state.lightColor).toBe('YELLOW');

    // At 5000ms, steps to ALL_RED.
    vi.advanceTimersByTime(1);
    expect(state.lightColor).toBe('ALL_RED');
    expect(state.desired_signals).toEqual(ALL_RED_SIGNALS);

    // Before 2s ALL_RED elapsed, still ALL_RED.
    vi.advanceTimersByTime(1999);
    expect(state.lightColor).toBe('ALL_RED');

    // At +2000ms, finally reaches GREEN on EAST_WEST.
    vi.advanceTimersByTime(1);
    expect(state.lightColor).toBe('GREEN');
    expect(state.activePhase).toBe('EAST_WEST');
    expect(state.desired_signals).toEqual({ NORTH_SOUTH: 'RED', EAST_WEST: 'GREEN' });

    timers.clearAll();
  });

  it('invalidates stale timer generation tokens after emergency preemption or degraded fail-safe', () => {
    const engine = new JunctionEngine({ yellowDurationMs: 5000, allRedDurationMs: 2000 });
    let state = engine.createInitialState('JUNCTION_A', 'Junction A', 0);

    // Start manual switch NS -> EW (creates YELLOW with timerGeneration = 2).
    const cmdRes = engine.applyCommand(
      state,
      { command: 'MANUAL_GREEN_REQUEST', direction: 'EAST_WEST' },
      0,
    );
    state = cmdRes.state;
    const staleGen = cmdRes.scheduledTimers.find((t) => t.kind === 'CLEARANCE_STEP')!.generation;
    expect(state.lightColor).toBe('YELLOW');

    // Controller NACK forces DEGRADED ALL_RED and bumps timerGeneration.
    state = engine.applyControllerFeedback(state, { status: 'NACK' }, 1000).state;
    expect(state.mode).toBe('DEGRADED');
    expect(state.desired_signals).toEqual(ALL_RED_SIGNALS);

    // Firing the old stale timer generation must be a strict no-op.
    const staleAttempt = engine.advanceTransition(state, staleGen, 5000);
    expect(staleAttempt).toBeNull();
    expect(state.mode).toBe('DEGRADED');
    expect(state.desired_signals).toEqual(ALL_RED_SIGNALS);
  });

  it('Invariant 4: divergence, NACK, OFFLINE, and ACK_TIMEOUT force DEGRADED ALL_RED until valid ACK', () => {
    const engine = new JunctionEngine();
    const initial = engine.createInitialState('JUNCTION_A', 'Junction A', 0);

    // Divergent actual_signals triggers DEGRADED.
    const diverged = engine.applyControllerFeedback(
      initial,
      { status: 'ACK', actual_signals: { NORTH_SOUTH: 'RED', EAST_WEST: 'GREEN' } },
      100,
    );
    expect(diverged.state.mode).toBe('DEGRADED');
    expect(diverged.state.desired_signals).toEqual(ALL_RED_SIGNALS);

    // Timeout triggers DEGRADED.
    const timedOut = engine.applyControllerFeedback(initial, { status: 'ACK_TIMEOUT' }, 200);
    expect(timedOut.state.mode).toBe('DEGRADED');
    expect(timedOut.state.controllerStatus).toBe('TIMEOUT');
    expect(timedOut.state.desired_signals).toEqual(ALL_RED_SIGNALS);

    // Cannot enter MANUAL while DEGRADED.
    expect(() =>
      engine.applyCommand(
        timedOut.state,
        { command: 'MANUAL_GREEN_REQUEST', direction: 'NORTH_SOUTH' },
        300,
      ),
    ).toThrow(DomainConflictError);

    // Valid ACK matching ALL_RED recovers to AUTOMATIC and schedules safe clearance.
    const recovered = engine.applyControllerFeedback(
      timedOut.state,
      { status: 'ACK', actual_signals: ALL_RED_SIGNALS },
      400,
    );
    expect(recovered.state.mode).toBe('AUTOMATIC');
    expect(recovered.state.controllerStatus).toBe('ONLINE');
    expect(recovered.scheduledTimers.some((t) => t.kind === 'CLEARANCE_STEP')).toBe(true);
  });
});

describe('Arbitration, Edge Cases, and Crash Recovery', () => {
  it('EMERGENCY preempts MANUAL mode and redirects mid-flight clearance safely', () => {
    const engine = new JunctionEngine({ yellowDurationMs: 5000, allRedDurationMs: 2000 });
    let state = engine.createInitialState('JUNCTION_A', 'Junction A', 0);

    // Operator forces NORTH_SOUTH manual green.
    state = engine.applyCommand(
      state,
      { command: 'MANUAL_GREEN_REQUEST', direction: 'NORTH_SOUTH' },
      100,
    ).state;
    expect(state.mode).toBe('MANUAL');

    // Operator cannot manually override if EMERGENCY is active; EMERGENCY preempts MANUAL.
    const emgRes = engine.applyTelemetryEvent(
      state,
      makeEvent({
        event_id: 'emg-1',
        direction: 'EAST_WEST',
        vehicle_id: 'amb-1',
        vehicle_type: 'EMERGENCY',
        sequence_no: 1,
      }),
      200,
    );
    state = emgRes.state;
    expect(state.mode).toBe('EMERGENCY');
    expect(state.lightColor).toBe('YELLOW');
    expect(state.pendingTargetPhase).toBe('EAST_WEST');

    // Manual request during EMERGENCY must be rejected with DomainConflictError.
    expect(() =>
      engine.applyCommand(
        state,
        { command: 'MANUAL_GREEN_REQUEST', direction: 'NORTH_SOUTH' },
        300,
      ),
    ).toThrow(DomainConflictError);
  });

  it('rejects conflicting manual commands mid-clearance', () => {
    const engine = new JunctionEngine();
    let state = engine.createInitialState('JUNCTION_A', 'Junction A', 0);

    state = engine.applyCommand(
      state,
      { command: 'MANUAL_GREEN_REQUEST', direction: 'EAST_WEST' },
      100,
    ).state;
    expect(state.lightColor).toBe('YELLOW');

    expect(() =>
      engine.applyCommand(
        state,
        { command: 'MANUAL_GREEN_REQUEST', direction: 'NORTH_SOUTH' },
        200,
      ),
    ).toThrow(DomainConflictError);
  });

  it('auto-expires MANUAL override after 60s inactivity', () => {
    const engine = new JunctionEngine({ manualTtlMs: 60000 });
    let state = engine.createInitialState('JUNCTION_A', 'Junction A', 0);

    const res = engine.applyCommand(
      state,
      { command: 'MANUAL_GREEN_REQUEST', direction: 'NORTH_SOUTH' },
      1000,
    );
    state = res.state;
    const expiryTimer = res.scheduledTimers.find((t) => t.kind === 'MANUAL_EXPIRY')!;
    expect(expiryTimer.delayMs).toBe(60000);

    const expired = engine.expireManualOverride(state, expiryTimer.generation, 61000);
    expect(expired).not.toBeNull();
    expect(expired!.state.mode).toBe('AUTOMATIC');
    expect(expired!.state.manualExpiresAt).toBeNull();
  });

  it('clamps queue counts at 0 on early VEHICLE_CLEARED and logs out-of-order sequence_no', () => {
    const engine = new JunctionEngine();
    let state = engine.createInitialState('JUNCTION_A', 'Junction A', 0);

    const earlyClear = engine.applyTelemetryEvent(
      state,
      makeEvent({
        event_id: 'clr-early',
        event_type: 'VEHICLE_CLEARED',
        direction: 'EAST_WEST',
        vehicle_id: 'ghost-1',
        sequence_no: 10,
      }),
      100,
    );
    state = earlyClear.state;
    expect(state.queues.EAST_WEST).toHaveLength(0);
    expect(earlyClear.warnings).toContain('QUEUE_UNDERFLOW_CLAMPED');

    const outOfOrder = engine.applyTelemetryEvent(
      state,
      makeEvent({
        event_id: 'arr-late',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'EAST_WEST',
        vehicle_id: 'v-late',
        sequence_no: 4,
      }),
      200,
    );
    expect(outOfOrder.warnings.some((w) => w.startsWith('OUT_OF_ORDER_SEQUENCE'))).toBe(true);
    expect(
      outOfOrder.auditEntries.some((a) => a.event_type === 'SEQUENCE_OUT_OF_ORDER'),
    ).toBe(true);
    expect(outOfOrder.state.lastSequenceNo).toBe(10);
    expect(outOfOrder.state.queues.EAST_WEST).toHaveLength(1);
  });

  it('recovers mid-transition crash (YELLOW or ALL_RED) into DEGRADED ALL_RED with SYSTEM_RECOVERY log', () => {
    const engine = new JunctionEngine();
    let state = engine.createInitialState('JUNCTION_A', 'Junction A', 0);
    state = engine.applyCommand(
      state,
      { command: 'MANUAL_GREEN_REQUEST', direction: 'EAST_WEST' },
      100,
    ).state;
    expect(state.lightColor).toBe('YELLOW');

    const recovered = engine.recoverOnStartup(state, 5000);
    expect(recovered.state.mode).toBe('DEGRADED');
    expect(recovered.state.lightColor).toBe('ALL_RED');
    expect(recovered.state.desired_signals).toEqual(ALL_RED_SIGNALS);
    expect(recovered.state.pendingTargetPhase).toBeNull();
    expect(recovered.auditEntries[0].event_type).toBe('SYSTEM_RECOVERY');
  });
});

