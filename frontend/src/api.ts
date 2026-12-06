import {
  AuditLogEntry,
  ControllerAckType,
  JunctionView,
  SignalPhase,
  VehicleType,
} from './types';

const API_BASE = '/api';

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...init,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_OFFLINE', 'Backend server is unreachable (connection refused or offline).');
  }

  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
  };
  if (!res.ok) {
    throw new ApiError(
      res.status,
      body.error ?? 'API_ERROR',
      body.message ?? `Request failed with status ${res.status}`,
    );
  }
  return body as T;
}

export async function fetchJunctions(): Promise<JunctionView[]> {
  const data = await requestJson<{ junctions: JunctionView[] }>('/junctions');
  return data.junctions;
}

export async function createJunction(id: string, name?: string): Promise<JunctionView> {
  const data = await requestJson<{ junction: JunctionView }>('/junctions', {
    method: 'POST',
    body: JSON.stringify({ id, name: name?.trim() || undefined }),
  });
  return data.junction;
}

export async function sendTelemetryEvent(payload: {
  event_id: string;
  junction_id: string;
  event_type: 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED';
  direction: SignalPhase;
  vehicle_id: string;
  vehicle_type: VehicleType;
  sequence_no: number;
  timestamp: number;
}): Promise<{ status: string; warnings?: string[]; junction?: JunctionView }> {
  return requestJson('/telemetry/events', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function sendOperatorCommand(
  junctionId: string,
  payload:
    | { command: 'MANUAL_GREEN_REQUEST'; direction: SignalPhase }
    | { command: 'RETURN_TO_AUTOMATIC' },
): Promise<JunctionView> {
  const data = await requestJson<{ junction: JunctionView }>(`/junctions/${junctionId}/commands`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.junction;
}

export async function sendControllerAck(payload: {
  junction_id: string;
  status: ControllerAckType;
  delay_ms?: number;
}): Promise<JunctionView> {
  const data = await requestJson<{ junction: JunctionView }>('/controller/ack', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.junction;
}

export async function fetchAuditHistory(
  junctionId: string,
  filters: { event_type?: string; direction?: string; mode?: string },
): Promise<AuditLogEntry[]> {
  const params = new URLSearchParams();
  if (filters.event_type) params.set('event_type', filters.event_type);
  if (filters.direction) params.set('direction', filters.direction);
  if (filters.mode) params.set('mode', filters.mode);
  params.set('limit', '80');

  const query = params.toString();
  const data = await requestJson<{ history: AuditLogEntry[] }>(
    `/junctions/${junctionId}/history${query ? `?${query}` : ''}`,
  );
  return data.history;
}

