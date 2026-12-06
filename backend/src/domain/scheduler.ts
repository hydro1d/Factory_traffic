import {
  JunctionState,
  PhaseScoreBreakdown,
  QueuedVehicle,
  SignalPhase,
  VehicleType,
} from './types.js';

export const VEHICLE_PRIORITY_WEIGHTS: Record<VehicleType, number> = {
  EMERGENCY: 1000,
  TRUCK: 30,
  FORKLIFT: 20,
  EMPLOYEE_VEHICLE: 10,
};

export const STARVATION_BOOST = 200;

export function oppositePhase(phase: SignalPhase): SignalPhase {
  return phase === 'NORTH_SOUTH' ? 'EAST_WEST' : 'NORTH_SOUTH';
}

export function calculatePhaseWaitSeconds(
  state: JunctionState,
  phase: SignalPhase,
  nowMs: number,
): number {
  if (state.activePhase === phase && state.lightColor === 'GREEN') {
    return 0;
  }

  const queue = state.queues[phase];
  if (queue.length === 0) {
    return 0;
  }

  let oldestArrival = queue[0].arrived_at;
  for (let i = 1; i < queue.length; i++) {
    if (queue[i].arrived_at < oldestArrival) {
      oldestArrival = queue[i].arrived_at;
    }
  }

  // Wait clock cannot predate the end of this phase's previous green interval.
  const waitStart = Math.max(state.lastGreenAt[phase], oldestArrival);
  return Math.max(0, (nowMs - waitStart) / 1000);
}

export function calculatePhaseScore(
  phase: SignalPhase,
  queue: readonly QueuedVehicle[],
  waitSeconds: number,
  starvationThresholdSec = 45,
): PhaseScoreBreakdown {
  const queueSize = queue.length;
  let priorityWeight = 0;
  for (const vehicle of queue) {
    priorityWeight += VEHICLE_PRIORITY_WEIGHTS[vehicle.vehicle_type];
  }

  const roundedWaitSeconds = Math.round(waitSeconds * 100) / 100;
  const waitScore = Math.round(waitSeconds * 2 * 100) / 100;
  const starvationBoost = waitSeconds > starvationThresholdSec ? STARVATION_BOOST : 0;
  const total = Math.round((queueSize + priorityWeight + waitScore + starvationBoost) * 100) / 100;

  return {
    phase,
    total,
    queueSize,
    priorityWeight,
    waitSeconds: roundedWaitSeconds,
    waitScore,
    starvationBoost,
  };
}

export function scoreAllPhases(
  state: JunctionState,
  nowMs: number,
  starvationThresholdSec = 45,
): Record<SignalPhase, PhaseScoreBreakdown> {
  const nsWait = calculatePhaseWaitSeconds(state, 'NORTH_SOUTH', nowMs);
  const ewWait = calculatePhaseWaitSeconds(state, 'EAST_WEST', nowMs);

  return {
    NORTH_SOUTH: calculatePhaseScore(
      'NORTH_SOUTH',
      state.queues.NORTH_SOUTH,
      nsWait,
      starvationThresholdSec,
    ),
    EAST_WEST: calculatePhaseScore(
      'EAST_WEST',
      state.queues.EAST_WEST,
      ewWait,
      starvationThresholdSec,
    ),
  };
}

export function findEmergencyPhase(state: JunctionState): SignalPhase | null {
  const nsHasEmergency = state.queues.NORTH_SOUTH.some((v) => v.vehicle_type === 'EMERGENCY');
  const ewHasEmergency = state.queues.EAST_WEST.some((v) => v.vehicle_type === 'EMERGENCY');

  if (nsHasEmergency && ewHasEmergency) {
    // Prefer currently active corridor if both sides have an emergency to avoid an unnecessary switch.
    return state.activePhase;
  }
  if (nsHasEmergency) return 'NORTH_SOUTH';
  if (ewHasEmergency) return 'EAST_WEST';
  return null;
}

export interface PhaseSelectionDecision {
  targetPhase: SignalPhase;
  reason: string;
  scores: Record<SignalPhase, PhaseScoreBreakdown>;
}

export function selectOptimalPhase(
  state: JunctionState,
  nowMs: number,
  minGreenMs: number,
  starvationThresholdSec = 45,
): PhaseSelectionDecision {
  const scores = scoreAllPhases(state, nowMs, starvationThresholdSec);
  const emergencyPhase = findEmergencyPhase(state);
  if (emergencyPhase) {
    return {
      targetPhase: emergencyPhase,
      reason: 'EMERGENCY_PREEMPTION',
      scores,
    };
  }

  const current = state.activePhase;
  const other = oppositePhase(current);
  const currentScore = scores[current];
  const otherScore = scores[other];

  if (otherScore.queueSize === 0) {
    return { targetPhase: current, reason: 'NO_WAITING_OPPOSING_TRAFFIC', scores };
  }

  // Immediately yield if active direction is empty and opposing direction has waiting vehicles.
  if (currentScore.queueSize === 0 && otherScore.queueSize > 0) {
    return { targetPhase: other, reason: 'ACTIVE_QUEUE_EMPTY', scores };
  }

  // Starvation protection overrides min-green dwell once wait exceeds threshold.
  if (otherScore.starvationBoost > 0 && currentScore.starvationBoost === 0) {
    return { targetPhase: other, reason: 'STARVATION_PROTECTION', scores };
  }

  const greenElapsed = nowMs - state.phaseStartedAt;
  if (greenElapsed < minGreenMs) {
    return { targetPhase: current, reason: 'MIN_GREEN_HOLD', scores };
  }

  if (otherScore.total > currentScore.total) {
    return { targetPhase: other, reason: 'HIGHER_PRIORITY_SCORE', scores };
  }

  return { targetPhase: current, reason: 'RETAIN_ACTIVE_PHASE', scores };
}

