import { useState } from 'react';
import {
  Activity,
  Car,
  CheckCircle2,
  Cpu,
  Flame,
  Forklift,
  Hand,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  Truck,
  Zap,
} from 'lucide-react';
import { sendControllerAck, sendOperatorCommand, sendTelemetryEvent } from '../api';
import { ControllerAckType, JunctionView, SignalPhase, VehicleType } from '../types';

export interface StressTestEntry {
  label: string;
  httpStatus: number;
  outcome: string;
}

interface ControlPanelProps {
  junction: JunctionView;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
}

const VEHICLE_OPTIONS: Array<{
  type: VehicleType;
  label: string;
  weight: string;
  icon: typeof Truck;
  accent: string;
}> = [
  { type: 'TRUCK', label: 'Truck', weight: '+30', icon: Truck, accent: 'text-sky-400' },
  { type: 'FORKLIFT', label: 'Forklift', weight: '+20', icon: Forklift, accent: 'text-amber-400' },
  {
    type: 'EMPLOYEE_VEHICLE',
    label: 'Employee',
    weight: '+10',
    icon: Car,
    accent: 'text-slate-300',
  },
  { type: 'EMERGENCY', label: 'Emergency', weight: '+1000', icon: Flame, accent: 'text-rose-400' },
];

export function ControlPanel({ junction, onRefresh, onError }: ControlPanelProps) {
  const [direction, setDirection] = useState<SignalPhase>('NORTH_SOUTH');
  const [vehicleType, setVehicleType] = useState<VehicleType>('TRUCK');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [stressResults, setStressResults] = useState<StressTestEntry[] | null>(null);

  const isTransitioning = junction.lightColor === 'YELLOW' || junction.lightColor === 'ALL_RED';
  const isEmergency = junction.mode === 'EMERGENCY';
  const isDegraded = junction.mode === 'DEGRADED';
  const manualDisabled = busyAction !== null || isTransitioning || isEmergency || isDegraded;

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setBusyAction(label);
    try {
      await fn();
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDispatchVehicle = (eventType: 'VEHICLE_ARRIVED' | 'VEHICLE_CLEARED') => {
    void runAction(eventType, async () => {
      const queue = junction.queues[direction];
      const matching = queue.find((v) => v.vehicle_type === vehicleType) ?? queue[0];
      const vehicleId =
        eventType === 'VEHICLE_CLEARED' && matching
          ? matching.vehicle_id
          : `${vehicleType.toLowerCase()}-${Date.now().toString(36)}-${Math.random()
              .toString(36)
              .slice(2, 6)}`;

      await sendTelemetryEvent({
        event_id: `ui-${crypto.randomUUID()}`,
        junction_id: junction.id,
        event_type: eventType,
        direction,
        vehicle_id: vehicleId,
        vehicle_type: vehicleType,
        sequence_no: junction.lastSequenceNo + 1,
        timestamp: Date.now(),
      });
    });
  };

  const handleCommand = (
    payload:
      | { command: 'MANUAL_GREEN_REQUEST'; direction: SignalPhase }
      | { command: 'RETURN_TO_AUTOMATIC' },
  ) => {
    void runAction(payload.command, async () => {
      await sendOperatorCommand(junction.id, payload);
    });
  };

  const handleControllerSim = (status: ControllerAckType) => {
    void runAction(`CTRL_${status}`, async () => {
      await sendControllerAck({
        junction_id: junction.id,
        status,
        delay_ms: status === 'DELAYED_ACK' ? 4500 : undefined,
      });
    });
  };

  const handleStressTest = () => {
    void runAction('STRESS_TEST', async () => {
      const baseSeq = junction.lastSequenceNo + 1;
      const dupId = `stress-dup-${Date.now()}`;

      // Seed the duplicate event ID first so the concurrent burst contains a true duplicate.
      await sendTelemetryEvent({
        event_id: dupId,
        junction_id: junction.id,
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH_SOUTH',
        vehicle_id: 'forklift-seed',
        vehicle_type: 'FORKLIFT',
        sequence_no: baseSeq,
        timestamp: Date.now(),
      });

      const rawFetch = async (
        label: string,
        path: string,
        body: Record<string, unknown>,
      ): Promise<StressTestEntry> => {
        const res = await fetch(`/api${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const json = (await res.json().catch(() => ({}))) as {
          status?: string;
          message?: string;
          warnings?: string[];
        };
        const detail =
          json.status ?? json.message ?? (res.ok ? 'OK' : `HTTP ${res.status}`);
        const warn =
          json.warnings && json.warnings.length > 0 ? ` (${json.warnings.join(', ')})` : '';
        return { label, httpStatus: res.status, outcome: `${detail}${warn}` };
      };

      const batch = await Promise.all([
        rawFetch('1. Forklift Arrival (N/S)', '/telemetry/events', {
          event_id: `stress-fork-${Date.now()}`,
          junction_id: junction.id,
          event_type: 'VEHICLE_ARRIVED',
          direction: 'NORTH_SOUTH',
          vehicle_id: `fork-${Date.now().toString(36)}`,
          vehicle_type: 'FORKLIFT',
          sequence_no: baseSeq + 1,
          timestamp: Date.now(),
        }),
        rawFetch('2. Truck Arrival (E/W, Out-of-Order Seq)', '/telemetry/events', {
          event_id: `stress-truck-${Date.now()}`,
          junction_id: junction.id,
          event_type: 'VEHICLE_ARRIVED',
          direction: 'EAST_WEST',
          vehicle_id: `truck-${Date.now().toString(36)}`,
          vehicle_type: 'TRUCK',
          sequence_no: Math.max(0, baseSeq - 1),
          timestamp: Date.now(),
        }),
        rawFetch('3. Emergency Vehicle (E/W)', '/telemetry/events', {
          event_id: `stress-emg-${Date.now()}`,
          junction_id: junction.id,
          event_type: 'VEHICLE_ARRIVED',
          direction: 'EAST_WEST',
          vehicle_id: `amb-${Date.now().toString(36)}`,
          vehicle_type: 'EMERGENCY',
          sequence_no: baseSeq + 2,
          timestamp: Date.now(),
        }),
        rawFetch('4. Manual Override (N/S)', `/junctions/${junction.id}/commands`, {
          command: 'MANUAL_GREEN_REQUEST',
          direction: 'NORTH_SOUTH',
        }),
        rawFetch('5. Duplicate Event ID', '/telemetry/events', {
          event_id: dupId,
          junction_id: junction.id,
          event_type: 'VEHICLE_ARRIVED',
          direction: 'NORTH_SOUTH',
          vehicle_id: 'forklift-seed',
          vehicle_type: 'FORKLIFT',
          sequence_no: baseSeq,
          timestamp: Date.now(),
        }),
      ]);

      setStressResults(batch);
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 shadow-xl backdrop-blur">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-200">
              Telemetry Simulator
            </h2>
          </div>
          <span className="font-mono text-[10px] text-slate-400">
            Next Seq #{junction.lastSequenceNo + 1}
          </span>
        </div>

        <div className="mb-3 grid grid-cols-2 gap-1.5 rounded-lg border border-slate-800 bg-slate-950 p-1">
          {(['NORTH_SOUTH', 'EAST_WEST'] as const).map((phase) => (
            <button
              key={phase}
              type="button"
              onClick={() => setDirection(phase)}
              className={`rounded-md px-2.5 py-1.5 font-mono text-xs font-semibold transition ${
                direction === phase
                  ? 'bg-sky-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {phase === 'NORTH_SOUTH' ? 'NORTH / SOUTH' : 'EAST / WEST'}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2">
          {VEHICLE_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = vehicleType === opt.type;
            return (
              <button
                key={opt.type}
                type="button"
                onClick={() => setVehicleType(opt.type)}
                className={`flex items-center justify-between rounded-lg border px-2.5 py-2 text-left transition ${
                  active
                    ? 'border-sky-500/70 bg-sky-950/50 text-slate-100'
                    : 'border-slate-800 bg-slate-950/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <span className="flex items-center gap-1.5 text-xs font-semibold">
                  <Icon className={`h-3.5 w-3.5 ${opt.accent}`} />
                  {opt.label}
                </span>
                <span className="font-mono text-[10px] text-slate-400">{opt.weight}</span>
              </button>
            );
          })}
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => handleDispatchVehicle('VEHICLE_ARRIVED')}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white shadow transition hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === 'VEHICLE_ARRIVED' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            Vehicle Arrived
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => handleDispatchVehicle('VEHICLE_CLEARED')}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === 'VEHICLE_CLEARED' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" />
            )}
            Vehicle Cleared
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 shadow-xl backdrop-blur">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Hand className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-200">
              Operator Intents
            </h2>
          </div>
          {isTransitioning ? (
            <span className="rounded bg-amber-950/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
              LOCKED MID-CLEARANCE
            </span>
          ) : isEmergency ? (
            <span className="rounded bg-rose-950/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-rose-300">
              EMERGENCY LOCK
            </span>
          ) : isDegraded ? (
            <span className="rounded bg-red-950/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-red-300">
              DEGRADED LOCK
            </span>
          ) : (
            <span className="font-mono text-[10px] text-slate-400">60s Manual TTL</span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={manualDisabled}
            onClick={() =>
              handleCommand({ command: 'MANUAL_GREEN_REQUEST', direction: 'NORTH_SOUTH' })
            }
            className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-900/50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Manual Green N/S
          </button>
          <button
            type="button"
            disabled={manualDisabled}
            onClick={() =>
              handleCommand({ command: 'MANUAL_GREEN_REQUEST', direction: 'EAST_WEST' })
            }
            className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-900/50 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Manual Green E/W
          </button>
        </div>

        <button
          type="button"
          disabled={busyAction !== null || isEmergency}
          onClick={() => handleCommand({ command: 'RETURN_TO_AUTOMATIC' })}
          className="mt-2 w-full rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-900/50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Return to AUTOMATIC
        </button>
      </div>

      <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 shadow-xl backdrop-blur">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-purple-400" />
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-200">
              PLC Watchdog Simulation
            </h2>
          </div>
          <span className="font-mono text-[10px] text-slate-400">Timeout: 3000ms</span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => handleControllerSim('ACK')}
            className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-900/50 disabled:opacity-50"
          >
            Send ACK / Recover
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => handleControllerSim('NACK')}
            className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-900/50 disabled:opacity-50"
          >
            Simulate NACK
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => handleControllerSim('OFFLINE')}
            className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-semibold text-rose-300 transition hover:bg-rose-900/50 disabled:opacity-50"
          >
            Simulate OFFLINE
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => handleControllerSim('DELAYED_ACK')}
            className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-xs font-semibold text-amber-300 transition hover:bg-amber-900/50 disabled:opacity-50"
          >
            Delayed ACK (4.5s)
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-indigo-500/40 bg-indigo-950/30 p-4 shadow-xl backdrop-blur">
        <div className="mb-1.5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-bold uppercase tracking-wider text-indigo-200">
              Concurrency Stress Test
            </h2>
          </div>
          {stressResults && (
            <span className="inline-flex items-center gap-1 rounded bg-emerald-950/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
              <CheckCircle2 className="h-3 w-3" />
              Serialized
            </span>
          )}
        </div>
        <p className="mb-3 text-xs text-slate-400">
          Dispatches 5 simultaneous <code className="text-indigo-300">Promise.all</code> requests
          (Forklift + Out-of-order Truck + Emergency + Manual + Duplicate ID).
        </p>

        <button
          type="button"
          disabled={busyAction !== null}
          onClick={handleStressTest}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3 py-2.5 text-xs font-bold uppercase tracking-wider text-white shadow-lg transition hover:bg-indigo-500 disabled:opacity-50"
        >
          {busyAction === 'STRESS_TEST' ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <ShieldAlert className="h-4 w-4" />
          )}
          Run Concurrent Stress Test
        </button>

        {stressResults && (
          <div className="mt-3 space-y-1.5 rounded-lg border border-slate-800 bg-slate-950/95 p-2.5">
            {stressResults.map((r) => (
              <div
                key={r.label}
                className="flex items-start justify-between gap-2 text-[11px] leading-tight"
              >
                <span className="font-medium text-slate-300">{r.label}</span>
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                    r.httpStatus >= 400
                      ? 'bg-amber-950 text-amber-300'
                      : 'bg-emerald-950 text-emerald-300'
                  }`}
                >
                  {r.httpStatus} · {r.outcome}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
