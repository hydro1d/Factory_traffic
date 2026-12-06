import {
  findEmergencyPhase,
  oppositePhase,
  scoreAllPhases,
  selectOptimalPhase,
} from './scheduler.js';
import {
  AuditEntryDraft,
  ControllerFeedback,
  DomainConflictError,
  DomainInvariantError,
  EngineConfig,
  EngineTransitionResult,
  JunctionState,
  OperatorCommand,
  PhaseScoreBreakdown,
  ScheduledTimer,
  SignalPair,
  SignalPhase,
  TelemetryEvent,
} from './types.js';

export const DEFAULT_ENGINE_CONFIG: EngineConfig = {
  yellowDurationMs: 5000,
  allRedDurationMs: 2000,
  manualTtlMs: 60000,
  minGreenMs: 3000,
  starvationThresholdSec: 45,
};

export const ALL_RED_SIGNALS: SignalPair = {
  NORTH_SOUTH: 'RED',
  EAST_WEST: 'RED',
};

export function signalsForPhase(phase: SignalPhase, color: 'GREEN' | 'YELLOW' | 'ALL_RED'): SignalPair {
  if (color === 'ALL_RED') {
    return { NORTH_SOUTH: 'RED', EAST_WEST: 'RED' };
  }
  return phase === 'NORTH_SOUTH'
    ? { NORTH_SOUTH: color, EAST_WEST: 'RED' }
    : { NORTH_SOUTH: 'RED', EAST_WEST: color };
}

export function signalsEqual(a: SignalPair, b: SignalPair): boolean {
  return a.NORTH_SOUTH === b.NORTH_SOUTH && a.EAST_WEST === b.EAST_WEST;
}

export function cloneState(state: JunctionState): JunctionState {
  return {
    ...state,
    desired_signals: { ...state.desired_signals },
    actual_signals: { ...state.actual_signals },
    queues: {
      NORTH_SOUTH: state.queues.NORTH_SOUTH.map((v) => ({ ...v })),
      EAST_WEST: state.queues.EAST_WEST.map((v) => ({ ...v })),
    },
    lastGreenAt: { ...state.lastGreenAt },
  };
}

export class JunctionEngine {
  readonly config: EngineConfig;

  constructor(config: Partial<EngineConfig> = {}) {
    this.config = { ...DEFAULT_ENGINE_CONFIG, ...config };
  }

  createInitialState(id: string, name?: string, nowMs = Date.now()): JunctionState {
    const initialSignals = signalsForPhase('NORTH_SOUTH', 'GREEN');
    return {
      id,
      name: name ?? id,
      mode: 'AUTOMATIC',
      activePhase: 'NORTH_SOUTH',
      lightColor: 'GREEN',
      pendingTargetPhase: null,
      desired_signals: initialSignals,
      actual_signals: { ...initialSignals },
      controllerStatus: 'ONLINE',
      queues: {
        NORTH_SOUTH: [],
        EAST_WEST: [],
      },
      phaseStartedAt: nowMs,
      lastGreenAt: {
        NORTH_SOUTH: nowMs,
        EAST_WEST: nowMs,
      },
      transitionEndsAt: null,
      manualExpiresAt: null,
      timerGeneration: 0,
      ackGeneration: 0,
      lastSequenceNo: 0,
      emergencyDirection: null,
      degradedReason: null,
    };
  }

  /**
   * Invariant 1 & 2 guard: ensures conflicting phases can never be active/green
   * simultaneously and rejects any illegal direct GREEN -> GREEN phase jump.
   */
  assertSignalPairSafe(signals: SignalPair): void {
    if (signals.NORTH_SOUTH === 'GREEN' && signals.EAST_WEST === 'GREEN') {
      throw new DomainInvariantError(
        'Safety invariant violated: NORTH_SOUTH and EAST_WEST cannot both be GREEN simultaneously.',
      );
    }
    if (
      (signals.NORTH_SOUTH === 'GREEN' && signals.EAST_WEST === 'YELLOW') ||
      (signals.NORTH_SOUTH === 'YELLOW' && signals.EAST_WEST === 'GREEN')
    ) {
      throw new DomainInvariantError(
        'Safety invariant violated: one corridor cannot be GREEN while the opposing corridor is YELLOW.',
      );
    }
    if (signals.NORTH_SOUTH === 'YELLOW' && signals.EAST_WEST === 'YELLOW') {
      throw new DomainInvariantError(
        'Safety invariant violated: both corridors cannot be YELLOW simultaneously.',
      );
    }
  }

  assertValidTransition(fromSignals: SignalPair, toSignals: SignalPair): void {
    this.assertSignalPairSafe(fromSignals);
    this.assertSignalPairSafe(toSignals);

    // Forbid direct GREEN -> GREEN phase change without stepping through YELLOW -> ALL_RED.
    if (fromSignals.NORTH_SOUTH === 'GREEN' && toSignals.EAST_WEST === 'GREEN') {
      throw new DomainInvariantError(
        'Mandatory clearance invariant violated: direct GREEN (NORTH_SOUTH) -> GREEN (EAST_WEST) transition is forbidden.',
      );
    }
    if (fromSignals.EAST_WEST === 'GREEN' && toSignals.NORTH_SOUTH === 'GREEN') {
      throw new DomainInvariantError(
        'Mandatory clearance invariant violated: direct GREEN (EAST_WEST) -> GREEN (NORTH_SOUTH) transition is forbidden.',
      );
    }
    // Forbid jumping straight from GREEN to ALL_RED or YELLOW to opposing GREEN.
    if (fromSignals.NORTH_SOUTH === 'YELLOW' && toSignals.EAST_WEST === 'GREEN') {
      throw new DomainInvariantError(
        'Mandatory clearance invariant violated: YELLOW must pass through ALL_RED before opposing GREEN.',
      );
    }
    if (fromSignals.EAST_WEST === 'YELLOW' && toSignals.NORTH_SOUTH === 'GREEN') {
      throw new DomainInvariantError(
        'Mandatory clearance invariant violated: YELLOW must pass through ALL_RED before opposing GREEN.',
      );
    }
  }

  /**
   * Explicit guarded low-level phase setter used internally and exposed for invariant verification.
   */
  applyDirectSignalUpdate(state: JunctionState, nextSignals: SignalPair): JunctionState {
    this.assertValidTransition(state.desired_signals, nextSignals);
    const next = cloneState(state);
    next.desired_signals = { ...nextSignals };
    return next;
  }

  getScores(state: JunctionState, nowMs = Date.now()): Record<SignalPhase, PhaseScoreBreakdown> {
    return scoreAllPhases(state, nowMs, this.config.starvationThresholdSec);
  }

  applyTelemetryEvent(
    currentState: JunctionState,
    event: TelemetryEvent,
    nowMs = Date.now(),
  ): EngineTransitionResult {
    const next = cloneState(currentState);
    const auditEntries: AuditEntryDraft[] = [];
    const scheduledTimers: ScheduledTimer[] = [];
    const warnings: string[] = [];
    const previousSignals = { ...next.desired_signals };

    if (event.sequence_no <= next.lastSequenceNo) {
      const warning = `OUT_OF_ORDER_SEQUENCE: received ${event.sequence_no}, expected > ${next.lastSequenceNo}`;
      warnings.push(warning);
      auditEntries.push({
        junction_id: next.id,
        event_type: 'SEQUENCE_OUT_OF_ORDER',
        direction: event.direction,
        mode: next.mode,
        details: {
          event_id: event.event_id,
          sequence_no: event.sequence_no,
          last_sequence_no: next.lastSequenceNo,
          vehicle_id: event.vehicle_id,
        },
        timestamp: nowMs,
      });
    } else {
      next.lastSequenceNo = event.sequence_no;
    }

    const eventTs =
      typeof event.timestamp === 'number'
        ? event.timestamp
        : Date.parse(event.timestamp) || nowMs;

    if (event.event_type === 'VEHICLE_ARRIVED') {
      const alreadyQueued = next.queues[event.direction].some(
        (v) => v.vehicle_id === event.vehicle_id,
      );
      if (!alreadyQueued) {
        next.queues[event.direction].push({
          vehicle_id: event.vehicle_id,
          vehicle_type: event.vehicle_type,
          arrived_at: Math.min(nowMs, eventTs),
        });
      }
      auditEntries.push({
        junction_id: next.id,
        event_type: 'VEHICLE_ARRIVED',
        direction: event.direction,
        mode: next.mode,
        details: {
          event_id: event.event_id,
          vehicle_id: event.vehicle_id,
          vehicle_type: event.vehicle_type,
          sequence_no: event.sequence_no,
          queue_size: next.queues[event.direction].length,
        },
        timestamp: nowMs,
      });
    } else {
      const queue = next.queues[event.direction];
      const exactIdx = queue.findIndex((v) => v.vehicle_id === event.vehicle_id);
      let underflowClamped = false;

      if (exactIdx !== -1) {
        queue.splice(exactIdx, 1);
      } else if (queue.length > 0) {
        // Fallback for out-of-order clear or operator clear without exact ID: remove oldest matching type or head.
        const typeIdx = queue.findIndex((v) => v.vehicle_type === event.vehicle_type);
        queue.splice(typeIdx !== -1 ? typeIdx : 0, 1);
      } else {
        // Clamp at 0 so early VEHICLE_CLEARED never causes negative queue count.
        underflowClamped = true;
        warnings.push('QUEUE_UNDERFLOW_CLAMPED');
      }

      auditEntries.push({
        junction_id: next.id,
        event_type: 'VEHICLE_CLEARED',
        direction: event.direction,
        mode: next.mode,
        details: {
          event_id: event.event_id,
          vehicle_id: event.vehicle_id,
          vehicle_type: event.vehicle_type,
          sequence_no: event.sequence_no,
          queue_size: next.queues[event.direction].length,
          underflow_clamped: underflowClamped,
        },
        timestamp: nowMs,
      });
    }

    if (next.mode !== 'DEGRADED') {
      const emergencyPhase = findEmergencyPhase(next);
      if (emergencyPhase) {
        if (next.mode !== 'EMERGENCY' || next.emergencyDirection !== emergencyPhase) {
          const previousMode = next.mode;
          next.mode = 'EMERGENCY';
          next.emergencyDirection = emergencyPhase;
          next.manualExpiresAt = null;
          auditEntries.push({
            junction_id: next.id,
            event_type: 'EMERGENCY_PREEMPTION',
            direction: emergencyPhase,
            mode: next.mode,
            details: {
              preempted_mode: previousMode,
              trigger_event_id: event.event_id,
            },
            timestamp: nowMs,
          });
        }
        this.ensureTargetPhase(next, emergencyPhase, nowMs, scheduledTimers, auditEntries);
      } else {
        if (next.mode === 'EMERGENCY') {
          next.mode = 'AUTOMATIC';
          next.emergencyDirection = null;
          auditEntries.push({
            junction_id: next.id,
            event_type: 'EMERGENCY_CLEARED',
            direction: event.direction,
            mode: next.mode,
            details: {
              trigger_event_id: event.event_id,
            },
            timestamp: nowMs,
          });
        }

        if (next.mode === 'AUTOMATIC' && next.lightColor === 'GREEN') {
          const decision = selectOptimalPhase(
            next,
            nowMs,
            this.config.minGreenMs,
            this.config.starvationThresholdSec,
          );
          if (decision.targetPhase !== next.activePhase) {
            this.ensureTargetPhase(
              next,
              decision.targetPhase,
              nowMs,
              scheduledTimers,
              auditEntries,
              decision.reason,
            );
          }
        }
      }
    }

    this.assertSignalPairSafe(next.desired_signals);
    return {
      state: next,
      auditEntries,
      scheduledTimers,
      signalsChanged: !signalsEqual(previousSignals, next.desired_signals),
      warnings,
    };
  }

  applyCommand(
    currentState: JunctionState,
    command: OperatorCommand,
    nowMs = Date.now(),
  ): EngineTransitionResult {
    const next = cloneState(currentState);
    const auditEntries: AuditEntryDraft[] = [];
    const scheduledTimers: ScheduledTimer[] = [];
    const previousSignals = { ...next.desired_signals };

    if (command.command === 'MANUAL_GREEN_REQUEST') {
      if (next.mode === 'DEGRADED') {
        throw new DomainConflictError(
          'Junction is in DEGRADED fail-safe mode; recover/ACK controller before manual override.',
        );
      }
      if (next.mode === 'EMERGENCY') {
        throw new DomainConflictError(
          'EMERGENCY preemption is active; manual override cannot preempt emergency corridor.',
        );
      }
      if (next.lightColor === 'YELLOW' || next.lightColor === 'ALL_RED') {
        throw new DomainConflictError(
          `Clearance transition (${next.lightColor}) is mid-flight; wait for phase to settle before issuing manual request.`,
        );
      }

      next.mode = 'MANUAL';
      next.timerGeneration += 1;
      next.manualExpiresAt = nowMs + this.config.manualTtlMs;

      auditEntries.push({
        junction_id: next.id,
        event_type: 'MANUAL_GREEN_REQUEST',
        direction: command.direction,
        mode: next.mode,
        details: {
          requested_direction: command.direction,
          operator_id: command.operator_id ?? 'operator',
          expires_at: next.manualExpiresAt,
        },
        timestamp: nowMs,
      });

      if (next.activePhase !== command.direction) {
        this.startClearanceSequence(
          next,
          command.direction,
          nowMs,
          scheduledTimers,
          auditEntries,
          'MANUAL_OVERRIDE',
        );
      } else {
        scheduledTimers.push({
          kind: 'MANUAL_EXPIRY',
          delayMs: this.config.manualTtlMs,
          generation: next.timerGeneration,
        });
      }
    } else if (command.command === 'RETURN_TO_AUTOMATIC') {
      if (next.mode === 'EMERGENCY') {
        throw new DomainConflictError(
          'EMERGENCY preemption is active; clear emergency vehicles before returning to AUTOMATIC.',
        );
      }
      if (next.mode === 'DEGRADED') {
        if (next.controllerStatus !== 'ONLINE') {
          throw new DomainConflictError(
            `Cannot exit DEGRADED mode while PLC controller status is ${next.controllerStatus}. Send valid ACK first.`,
          );
        }
        next.mode = 'AUTOMATIC';
        next.degradedReason = null;
        next.actual_signals = { ...next.desired_signals };
        auditEntries.push({
          junction_id: next.id,
          event_type: 'DEGRADED_RECOVERED',
          direction: 'BOTH',
          mode: next.mode,
          details: { operator_id: command.operator_id ?? 'operator' },
          timestamp: nowMs,
        });
        this.recoverFromAllRedIfNeeded(next, nowMs, scheduledTimers, auditEntries);
      } else {
        const previousMode = next.mode;
        next.mode = 'AUTOMATIC';
        next.manualExpiresAt = null;
        if (previousMode === 'MANUAL') {
          // Bump generation so any pending manual-expiry timer becomes a no-op without cancelling active clearance.
          if (next.lightColor === 'GREEN') {
            next.timerGeneration += 1;
          }
        }
        auditEntries.push({
          junction_id: next.id,
          event_type: 'RETURN_TO_AUTOMATIC',
          direction: next.activePhase,
          mode: next.mode,
          details: {
            previous_mode: previousMode,
            operator_id: command.operator_id ?? 'operator',
          },
          timestamp: nowMs,
        });

        if (next.lightColor === 'GREEN') {
          const decision = selectOptimalPhase(
            next,
            nowMs,
            this.config.minGreenMs,
            this.config.starvationThresholdSec,
          );
          if (decision.targetPhase !== next.activePhase) {
            this.ensureTargetPhase(
              next,
              decision.targetPhase,
              nowMs,
              scheduledTimers,
              auditEntries,
              decision.reason,
            );
          }
        }
      }
    }

    this.assertSignalPairSafe(next.desired_signals);
    return {
      state: next,
      auditEntries,
      scheduledTimers,
      signalsChanged: !signalsEqual(previousSignals, next.desired_signals),
      warnings: [],
    };
  }

  /**
   * Periodic scheduler evaluation for AUTOMATIC mode so wait-time growth and
   * >45s starvation protection trigger transitions even without new vehicle arrivals.
   */
  evaluateScheduler(currentState: JunctionState, nowMs = Date.now()): EngineTransitionResult | null {
    if (currentState.mode !== 'AUTOMATIC' || currentState.lightColor !== 'GREEN') {
      return null;
    }

    const decision = selectOptimalPhase(
      currentState,
      nowMs,
      this.config.minGreenMs,
      this.config.starvationThresholdSec,
    );
    if (decision.targetPhase === currentState.activePhase) {
      return null;
    }

    const next = cloneState(currentState);
    const auditEntries: AuditEntryDraft[] = [];
    const scheduledTimers: ScheduledTimer[] = [];
    const previousSignals = { ...next.desired_signals };

    this.startClearanceSequence(
      next,
      decision.targetPhase,
      nowMs,
      scheduledTimers,
      auditEntries,
      decision.reason,
    );

    this.assertSignalPairSafe(next.desired_signals);
    return {
      state: next,
      auditEntries,
      scheduledTimers,
      signalsChanged: !signalsEqual(previousSignals, next.desired_signals),
      warnings: [],
    };
  }

  /**
   * Advances a mid-flight YELLOW -> ALL_RED -> GREEN clearance step if timerGeneration matches.
   */
  advanceTransition(
    currentState: JunctionState,
    expectedGeneration: number,
    nowMs = Date.now(),
  ): EngineTransitionResult | null {
    if (currentState.timerGeneration !== expectedGeneration) {
      return null;
    }
    if (currentState.mode === 'DEGRADED') {
      return null;
    }

    const next = cloneState(currentState);
    const auditEntries: AuditEntryDraft[] = [];
    const scheduledTimers: ScheduledTimer[] = [];
    const previousSignals = { ...next.desired_signals };

    if (next.lightColor === 'YELLOW') {
      const nextSignals = { ...ALL_RED_SIGNALS };
      this.assertValidTransition(next.desired_signals, nextSignals);

      next.lightColor = 'ALL_RED';
      next.desired_signals = nextSignals;
      next.phaseStartedAt = nowMs;
      next.lastGreenAt[next.activePhase] = nowMs;
      next.transitionEndsAt = nowMs + this.config.allRedDurationMs;
      next.timerGeneration += 1;

      scheduledTimers.push({
        kind: 'CLEARANCE_STEP',
        delayMs: this.config.allRedDurationMs,
        generation: next.timerGeneration,
      });

      auditEntries.push({
        junction_id: next.id,
        event_type: 'PHASE_ALL_RED',
        direction: 'BOTH',
        mode: next.mode,
        details: {
          from_phase: next.activePhase,
          pending_target_phase: next.pendingTargetPhase,
          duration_ms: this.config.allRedDurationMs,
        },
        timestamp: nowMs,
      });
    } else if (next.lightColor === 'ALL_RED') {
      const targetPhase = next.pendingTargetPhase ?? next.activePhase;
      const nextSignals = signalsForPhase(targetPhase, 'GREEN');
      this.assertValidTransition(next.desired_signals, nextSignals);

      next.activePhase = targetPhase;
      next.lightColor = 'GREEN';
      next.pendingTargetPhase = null;
      next.desired_signals = nextSignals;
      next.phaseStartedAt = nowMs;
      next.lastGreenAt[targetPhase] = nowMs;
      next.transitionEndsAt = null;
      next.timerGeneration += 1;

      if (next.mode === 'MANUAL' && next.manualExpiresAt !== null) {
        const remainingManual = Math.max(0, next.manualExpiresAt - nowMs);
        scheduledTimers.push({
          kind: 'MANUAL_EXPIRY',
          delayMs: remainingManual,
          generation: next.timerGeneration,
        });
      }

      auditEntries.push({
        junction_id: next.id,
        event_type: 'PHASE_GREEN',
        direction: targetPhase,
        mode: next.mode,
        details: {
          active_phase: targetPhase,
          desired_signals: next.desired_signals,
        },
        timestamp: nowMs,
      });

      // After completing a transition in AUTOMATIC mode, verify if an emergency or higher-priority shift is waiting.
      if (next.mode === 'AUTOMATIC') {
        const emergencyPhase = findEmergencyPhase(next);
        if (emergencyPhase && emergencyPhase !== next.activePhase) {
          next.mode = 'EMERGENCY';
          next.emergencyDirection = emergencyPhase;
          this.startClearanceSequence(
            next,
            emergencyPhase,
            nowMs,
            scheduledTimers,
            auditEntries,
            'EMERGENCY_PREEMPTION',
          );
        }
      }
    } else {
      return null;
    }

    this.assertSignalPairSafe(next.desired_signals);
    return {
      state: next,
      auditEntries,
      scheduledTimers,
      signalsChanged: !signalsEqual(previousSignals, next.desired_signals),
      warnings: [],
    };
  }

  expireManualOverride(
    currentState: JunctionState,
    expectedGeneration: number,
    nowMs = Date.now(),
  ): EngineTransitionResult | null {
    if (currentState.timerGeneration !== expectedGeneration) {
      return null;
    }
    if (currentState.mode !== 'MANUAL') {
      return null;
    }
    // Never expire while mid-clearance; phase_green will reschedule remaining or complete cleanly.
    if (currentState.lightColor !== 'GREEN') {
      return null;
    }

    const next = cloneState(currentState);
    const auditEntries: AuditEntryDraft[] = [];
    const scheduledTimers: ScheduledTimer[] = [];
    const previousSignals = { ...next.desired_signals };

    next.mode = 'AUTOMATIC';
    next.manualExpiresAt = null;
    next.timerGeneration += 1;

    auditEntries.push({
      junction_id: next.id,
      event_type: 'MANUAL_OVERRIDE_EXPIRED',
      direction: next.activePhase,
      mode: next.mode,
      details: { ttl_ms: this.config.manualTtlMs },
      timestamp: nowMs,
    });

    const decision = selectOptimalPhase(
      next,
      nowMs,
      this.config.minGreenMs,
      this.config.starvationThresholdSec,
    );
    if (decision.targetPhase !== next.activePhase) {
      this.ensureTargetPhase(
        next,
        decision.targetPhase,
        nowMs,
        scheduledTimers,
        auditEntries,
        decision.reason,
      );
    }

    this.assertSignalPairSafe(next.desired_signals);
    return {
      state: next,
      auditEntries,
      scheduledTimers,
      signalsChanged: !signalsEqual(previousSignals, next.desired_signals),
      warnings: [],
    };
  }

  applyControllerFeedback(
    currentState: JunctionState,
    feedback: ControllerFeedback,
    nowMs = Date.now(),
  ): EngineTransitionResult {
    const next = cloneState(currentState);
    const auditEntries: AuditEntryDraft[] = [];
    const scheduledTimers: ScheduledTimer[] = [];
    const previousSignals = { ...next.desired_signals };

    if (feedback.status === 'ACK') {
      const reportedSignals = feedback.actual_signals ?? { ...next.desired_signals };
      this.assertSignalPairSafe(reportedSignals);

      // Invariant 4: divergence between desired and actual forces DEGRADED ALL_RED fail-safe.
      if (!signalsEqual(reportedSignals, next.desired_signals)) {
        next.actual_signals = { ...reportedSignals };
        this.forceDegraded(
          next,
          'SIGNAL_DIVERGENCE',
          'Controller reported actual_signals diverging from desired_signals',
          nowMs,
          auditEntries,
        );
      } else {
        next.controllerStatus = 'ONLINE';
        next.actual_signals = { ...next.desired_signals };
        auditEntries.push({
          junction_id: next.id,
          event_type: 'CONTROLLER_ACK',
          direction: 'BOTH',
          mode: next.mode,
          details: { actual_signals: next.actual_signals },
          timestamp: nowMs,
        });

        if (next.mode === 'DEGRADED') {
          next.mode = 'AUTOMATIC';
          next.degradedReason = null;
          auditEntries.push({
            junction_id: next.id,
            event_type: 'DEGRADED_RECOVERED',
            direction: 'BOTH',
            mode: next.mode,
            details: { trigger: 'CONTROLLER_ACK' },
            timestamp: nowMs,
          });
          this.recoverFromAllRedIfNeeded(next, nowMs, scheduledTimers, auditEntries);
        }
      }
    } else if (feedback.status === 'NACK') {
      next.controllerStatus = 'NACK';
      this.forceDegraded(
        next,
        'CONTROLLER_NACK',
        feedback.reason ?? 'PLC controller rejected signal command (NACK)',
        nowMs,
        auditEntries,
      );
    } else if (feedback.status === 'OFFLINE') {
      next.controllerStatus = 'OFFLINE';
      this.forceDegraded(
        next,
        'CONTROLLER_OFFLINE',
        feedback.reason ?? 'PLC controller reported OFFLINE',
        nowMs,
        auditEntries,
      );
    } else if (feedback.status === 'ACK_TIMEOUT') {
      next.controllerStatus = 'TIMEOUT';
      this.forceDegraded(
        next,
        'CONTROLLER_ACK_TIMEOUT',
        feedback.reason ?? 'PLC controller ACK watchdog timed out',
        nowMs,
        auditEntries,
      );
    }

    this.assertSignalPairSafe(next.desired_signals);
    return {
      state: next,
      auditEntries,
      scheduledTimers,
      signalsChanged: !signalsEqual(previousSignals, next.desired_signals),
      warnings: [],
    };
  }

  /**
   * Startup hydration recovery: if process crashed mid-transition (YELLOW or ALL_RED),
   * safely drop to ALL_RED fail-safe (DEGRADED) and emit SYSTEM_RECOVERY audit entry.
   */
  recoverOnStartup(currentState: JunctionState, nowMs = Date.now()): EngineTransitionResult {
    const next = cloneState(currentState);
    const auditEntries: AuditEntryDraft[] = [];
    const scheduledTimers: ScheduledTimer[] = [];
    const previousSignals = { ...next.desired_signals };

    next.timerGeneration += 1;
    next.ackGeneration += 1;

    if (next.lightColor === 'YELLOW' || next.lightColor === 'ALL_RED') {
      next.mode = 'DEGRADED';
      next.lightColor = 'ALL_RED';
      next.pendingTargetPhase = null;
      next.transitionEndsAt = null;
      next.manualExpiresAt = null;
      next.desired_signals = { ...ALL_RED_SIGNALS };
      next.degradedReason = 'MID_TRANSITION_CRASH_RECOVERY';
      next.phaseStartedAt = nowMs;

      auditEntries.push({
        junction_id: next.id,
        event_type: 'SYSTEM_RECOVERY',
        direction: 'BOTH',
        mode: next.mode,
        details: {
          previous_light_color: currentState.lightColor,
          previous_mode: currentState.mode,
          action: 'FORCED_ALL_RED_DEGRADED',
        },
        timestamp: nowMs,
      });
    } else if (next.mode === 'MANUAL') {
      if (next.manualExpiresAt !== null && next.manualExpiresAt <= nowMs) {
        next.mode = 'AUTOMATIC';
        next.manualExpiresAt = null;
        auditEntries.push({
          junction_id: next.id,
          event_type: 'SYSTEM_RECOVERY',
          direction: next.activePhase,
          mode: next.mode,
          details: { action: 'EXPIRED_STALE_MANUAL_OVERRIDE' },
          timestamp: nowMs,
        });
      } else if (next.manualExpiresAt !== null) {
        scheduledTimers.push({
          kind: 'MANUAL_EXPIRY',
          delayMs: next.manualExpiresAt - nowMs,
          generation: next.timerGeneration,
        });
        auditEntries.push({
          junction_id: next.id,
          event_type: 'SYSTEM_RECOVERY',
          direction: next.activePhase,
          mode: next.mode,
          details: {
            action: 'RESUMED_MANUAL_TTL_TIMER',
            remaining_ms: next.manualExpiresAt - nowMs,
          },
          timestamp: nowMs,
        });
      }
    } else {
      auditEntries.push({
        junction_id: next.id,
        event_type: 'SYSTEM_RECOVERY',
        direction: next.activePhase,
        mode: next.mode,
        details: { action: 'HYDRATED_STEADY_STATE' },
        timestamp: nowMs,
      });
    }

    this.assertSignalPairSafe(next.desired_signals);
    return {
      state: next,
      auditEntries,
      scheduledTimers,
      signalsChanged: !signalsEqual(previousSignals, next.desired_signals),
      warnings: [],
    };
  }

  private ensureTargetPhase(
    next: JunctionState,
    targetPhase: SignalPhase,
    nowMs: number,
    scheduledTimers: ScheduledTimer[],
    auditEntries: AuditEntryDraft[],
    reason = 'PHASE_SWITCH',
  ): void {
    if (next.lightColor === 'GREEN') {
      if (next.activePhase !== targetPhase) {
        this.startClearanceSequence(
          next,
          targetPhase,
          nowMs,
          scheduledTimers,
          auditEntries,
          reason,
        );
      }
      return;
    }

    // Mid-clearance (YELLOW or ALL_RED): safely redirect the pending target phase without skipping clearance.
    if (next.pendingTargetPhase !== targetPhase) {
      next.pendingTargetPhase = targetPhase;
      auditEntries.push({
        junction_id: next.id,
        event_type: 'TRANSITION_TARGET_REDIRECTED',
        direction: targetPhase,
        mode: next.mode,
        details: {
          current_light: next.lightColor,
          new_target_phase: targetPhase,
          reason,
        },
        timestamp: nowMs,
      });
    }
  }

  private startClearanceSequence(
    next: JunctionState,
    targetPhase: SignalPhase,
    nowMs: number,
    scheduledTimers: ScheduledTimer[],
    auditEntries: AuditEntryDraft[],
    reason: string,
  ): void {
    const yellowSignals = signalsForPhase(next.activePhase, 'YELLOW');
    this.assertValidTransition(next.desired_signals, yellowSignals);

    next.lightColor = 'YELLOW';
    next.pendingTargetPhase = targetPhase;
    next.desired_signals = yellowSignals;
    next.phaseStartedAt = nowMs;
    next.transitionEndsAt = nowMs + this.config.yellowDurationMs;
    next.timerGeneration += 1;

    scheduledTimers.push({
      kind: 'CLEARANCE_STEP',
      delayMs: this.config.yellowDurationMs,
      generation: next.timerGeneration,
    });

    auditEntries.push({
      junction_id: next.id,
      event_type: 'PHASE_YELLOW',
      direction: next.activePhase,
      mode: next.mode,
      details: {
        from_phase: next.activePhase,
        to_phase: targetPhase,
        reason,
        duration_ms: this.config.yellowDurationMs,
      },
      timestamp: nowMs,
    });
  }

  private forceDegraded(
    next: JunctionState,
    eventType: string,
    reason: string,
    nowMs: number,
    auditEntries: AuditEntryDraft[],
  ): void {
    next.mode = 'DEGRADED';
    next.lightColor = 'ALL_RED';
    next.pendingTargetPhase = null;
    next.transitionEndsAt = null;
    next.manualExpiresAt = null;
    next.desired_signals = { ...ALL_RED_SIGNALS };
    next.phaseStartedAt = nowMs;
    next.timerGeneration += 1;
    next.degradedReason = reason;

    auditEntries.push({
      junction_id: next.id,
      event_type: eventType,
      direction: 'BOTH',
      mode: next.mode,
      details: {
        reason,
        desired_signals: next.desired_signals,
        actual_signals: next.actual_signals,
      },
      timestamp: nowMs,
    });
  }

  private recoverFromAllRedIfNeeded(
    next: JunctionState,
    nowMs: number,
    scheduledTimers: ScheduledTimer[],
    auditEntries: AuditEntryDraft[],
  ): void {
    if (next.lightColor !== 'ALL_RED') {
      return;
    }
    const emergencyPhase = findEmergencyPhase(next);
    let targetPhase: SignalPhase;
    if (emergencyPhase) {
      next.mode = 'EMERGENCY';
      next.emergencyDirection = emergencyPhase;
      targetPhase = emergencyPhase;
    } else {
      const scores = scoreAllPhases(next, nowMs, this.config.starvationThresholdSec);
      targetPhase =
        scores.EAST_WEST.total > scores.NORTH_SOUTH.total
          ? 'EAST_WEST'
          : oppositePhase('EAST_WEST');
    }

    next.pendingTargetPhase = targetPhase;
    next.transitionEndsAt = nowMs + this.config.allRedDurationMs;
    next.timerGeneration += 1;

    scheduledTimers.push({
      kind: 'CLEARANCE_STEP',
      delayMs: this.config.allRedDurationMs,
      generation: next.timerGeneration,
    });

    auditEntries.push({
      junction_id: next.id,
      event_type: 'RECOVERY_CLEARANCE_SCHEDULED',
      direction: targetPhase,
      mode: next.mode,
      details: {
        target_phase: targetPhase,
        all_red_hold_ms: this.config.allRedDurationMs,
      },
      timestamp: nowMs,
    });
  }
}

/**
 * Pure domain timer coordinator using setTimeout + generation tokens so stale
 * timers from preempted or crashed transitions never mutate current state.
 */
export class JunctionTimerCoordinator {
  private readonly activeTimers = new Map<string, ReturnType<typeof setTimeout>>();

  schedule(
    junctionId: string,
    timer: ScheduledTimer,
    onFire: (timer: ScheduledTimer) => void,
  ): void {
    const key = `${junctionId}:${timer.kind}`;
    const existing = this.activeTimers.get(key);
    if (existing) {
      clearTimeout(existing);
      this.activeTimers.delete(key);
    }

    const handle = setTimeout(() => {
      this.activeTimers.delete(key);
      onFire(timer);
    }, Math.max(0, timer.delayMs));

    if (typeof handle.unref === 'function') {
      handle.unref();
    }
    this.activeTimers.set(key, handle);
  }

  cancelAll(junctionId: string): void {
    for (const kind of ['CLEARANCE_STEP', 'MANUAL_EXPIRY'] as const) {
      const key = `${junctionId}:${kind}`;
      const existing = this.activeTimers.get(key);
      if (existing) {
        clearTimeout(existing);
        this.activeTimers.delete(key);
      }
    }
  }

  clearAll(): void {
    for (const handle of this.activeTimers.values()) {
      clearTimeout(handle);
    }
    this.activeTimers.clear();
  }
}
