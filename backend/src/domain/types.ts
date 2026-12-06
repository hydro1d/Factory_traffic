export type SignalPhase = 'NORTH_SOUTH' | 'EAST_WEST';

export type LightColor = 'GREEN' | 'YELLOW' | 'ALL_RED';

export type DirectionLight = 'GREEN' | 'YELLOW' | 'RED';

export interface SignalPair {
  NORTH_SOUTH: DirectionLight;
  EAST_WEST: DirectionLight;
}

export type Mode = 'AUTOMATIC' | 'MANUAL' | 'EMERGENCY' | 'DEGRADED';

export type VehicleType = 'EMERGENCY' | 'TRUCK' | 'FORKLIFT' | 'EMPLOYEE_VEHICLE';

export type TelemetryEventType = 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED';

export type ControllerStatus = 'ONLINE' | 'PENDING_ACK' | 'NACK' | 'OFFLINE' | 'TIMEOUT';

export type ControllerAckType = 'ACK' | 'NACK' | 'OFFLINE' | 'DELAYED_ACK';

export interface QueuedVehicle {
  vehicle_id: string;
  vehicle_type: VehicleType;
  arrived_at: number;
}

export interface TelemetryEvent {
  event_id: string;
  junction_id: string;
  event_type: TelemetryEventType;
  direction: SignalPhase;
  vehicle_id: string;
  vehicle_type: VehicleType;
  sequence_no: number;
  timestamp: string | number;
}

export type OperatorCommand =
  | {
      command: 'MANUAL_GREEN_REQUEST';
      direction: SignalPhase;
      operator_id?: string;
    }
  | {
      command: 'RETURN_TO_AUTOMATIC';
      operator_id?: string;
    };

export interface ControllerFeedback {
  status: 'ACK' | 'NACK' | 'OFFLINE' | 'ACK_TIMEOUT';
  actual_signals?: SignalPair;
  reason?: string;
}

export interface JunctionState {
  id: string;
  name: string;
  mode: Mode;
  activePhase: SignalPhase;
  lightColor: LightColor;
  pendingTargetPhase: SignalPhase | null;
  desired_signals: SignalPair;
  actual_signals: SignalPair;
  controllerStatus: ControllerStatus;
  queues: Record<SignalPhase, QueuedVehicle[]>;
  phaseStartedAt: number;
  lastGreenAt: Record<SignalPhase, number>;
  transitionEndsAt: number | null;
  manualExpiresAt: number | null;
  timerGeneration: number;
  ackGeneration: number;
  lastSequenceNo: number;
  emergencyDirection: SignalPhase | null;
  degradedReason: string | null;
}

export interface AuditEntryDraft {
  junction_id: string;
  event_type: string;
  direction: SignalPhase | 'BOTH' | null;
  mode: Mode;
  details: Record<string, unknown>;
  timestamp: number;
}

export interface ScheduledTimer {
  kind: 'CLEARANCE_STEP' | 'MANUAL_EXPIRY';
  delayMs: number;
  generation: number;
}

export interface EngineTransitionResult {
  state: JunctionState;
  auditEntries: AuditEntryDraft[];
  scheduledTimers: ScheduledTimer[];
  signalsChanged: boolean;
  warnings: string[];
}

export interface PhaseScoreBreakdown {
  phase: SignalPhase;
  total: number;
  queueSize: number;
  priorityWeight: number;
  waitSeconds: number;
  waitScore: number;
  starvationBoost: number;
}

export interface EngineConfig {
  yellowDurationMs: number;
  allRedDurationMs: number;
  manualTtlMs: number;
  minGreenMs: number;
  starvationThresholdSec: number;
}

export class DomainInvariantError extends Error {
  readonly code = 'DOMAIN_INVARIANT_VIOLATION';
  constructor(message: string) {
    super(message);
    this.name = 'DomainInvariantError';
  }
}

export class DomainConflictError extends Error {
  readonly code = 'DOMAIN_CONFLICT';
  constructor(message: string) {
    super(message);
    this.name = 'DomainConflictError';
  }
}

export class DomainValidationError extends Error {
  readonly code = 'DOMAIN_VALIDATION_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'DomainValidationError';
  }
}

