export type SignalPhase = 'NORTH_SOUTH' | 'EAST_WEST';
export type LightColor = 'GREEN' | 'YELLOW' | 'ALL_RED';
export type DirectionLight = 'GREEN' | 'YELLOW' | 'RED';
export type Mode = 'AUTOMATIC' | 'MANUAL' | 'EMERGENCY' | 'DEGRADED';
export type VehicleType = 'EMERGENCY' | 'TRUCK' | 'FORKLIFT' | 'EMPLOYEE_VEHICLE';
export type ControllerStatus = 'ONLINE' | 'PENDING_ACK' | 'NACK' | 'OFFLINE' | 'TIMEOUT';
export type ControllerAckType = 'ACK' | 'NACK' | 'OFFLINE' | 'DELAYED_ACK';

export interface SignalPair {
  NORTH_SOUTH: DirectionLight;
  EAST_WEST: DirectionLight;
}

export interface QueuedVehicle {
  vehicle_id: string;
  vehicle_type: VehicleType;
  arrived_at: number;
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

export interface JunctionView {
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
  transitionEndsAt: number | null;
  manualExpiresAt: number | null;
  lastSequenceNo: number;
  emergencyDirection: SignalPhase | null;
  degradedReason: string | null;
  scores: Record<SignalPhase, PhaseScoreBreakdown>;
  transitionRemainingMs: number | null;
  manualRemainingMs: number | null;
}

export interface AuditLogEntry {
  id: number;
  junction_id: string;
  event_type: string;
  direction: string | null;
  mode: Mode;
  details: Record<string, unknown>;
  timestamp: number;
}

