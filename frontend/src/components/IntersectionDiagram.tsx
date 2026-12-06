import { AlertTriangle, Car, Flame, Forklift, Truck } from 'lucide-react';
import { DirectionLight, JunctionView, QueuedVehicle, VehicleType } from '../types';

function SignalLamp({ color, label }: { color: DirectionLight; label: string }) {
  const isRed = color === 'RED';
  const isYellow = color === 'YELLOW';
  const isGreen = color === 'GREEN';

  return (
    <div className="flex flex-col items-center gap-1 rounded-lg border border-slate-700 bg-slate-900/95 px-2.5 py-2 shadow-lg">
      <span className="text-[10px] font-semibold tracking-wider text-slate-400">{label}</span>
      <div className="flex gap-1.5">
        <span
          className={`h-3.5 w-3.5 rounded-full border ${
            isRed
              ? 'border-red-300 bg-red-500 shadow-[0_0_10px_rgba(239,68,68,0.9)]'
              : 'border-slate-700 bg-slate-800'
          }`}
        />
        <span
          className={`h-3.5 w-3.5 rounded-full border ${
            isYellow
              ? 'border-amber-200 bg-amber-400 shadow-[0_0_10px_rgba(251,191,36,0.9)]'
              : 'border-slate-700 bg-slate-800'
          }`}
        />
        <span
          className={`h-3.5 w-3.5 rounded-full border ${
            isGreen
              ? 'border-emerald-200 bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.9)]'
              : 'border-slate-700 bg-slate-800'
          }`}
        />
      </div>
      <span
        className={`font-mono text-[11px] font-bold ${
          isGreen ? 'text-emerald-400' : isYellow ? 'text-amber-300' : 'text-red-400'
        }`}
      >
        {color}
      </span>
    </div>
  );
}

function VehicleIcon({ type }: { type: VehicleType }) {
  if (type === 'EMERGENCY') return <Flame className="h-3.5 w-3.5 text-rose-400" />;
  if (type === 'TRUCK') return <Truck className="h-3.5 w-3.5 text-sky-400" />;
  if (type === 'FORKLIFT') return <Forklift className="h-3.5 w-3.5 text-amber-400" />;
  return <Car className="h-3.5 w-3.5 text-slate-300" />;
}

function QueueBadges({ vehicles }: { vehicles: QueuedVehicle[] }) {
  if (vehicles.length === 0) {
    return <span className="font-mono text-xs text-slate-500">0 queued</span>;
  }

  return (
    <div className="flex flex-wrap items-center justify-center gap-1">
      {vehicles.slice(0, 6).map((v) => (
        <span
          key={v.vehicle_id}
          title={`${v.vehicle_type} (${v.vehicle_id})`}
          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${
            v.vehicle_type === 'EMERGENCY'
              ? 'border-rose-500/60 bg-rose-950/70 text-rose-200'
              : 'border-slate-700 bg-slate-800/90 text-slate-200'
          }`}
        >
          <VehicleIcon type={v.vehicle_type} />
          {v.vehicle_type === 'EMPLOYEE_VEHICLE' ? 'EMP' : v.vehicle_type.slice(0, 4)}
        </span>
      ))}
      {vehicles.length > 6 && (
        <span className="font-mono text-[10px] text-slate-400">+{vehicles.length - 6}</span>
      )}
    </div>
  );
}

export function IntersectionDiagram({ junction }: { junction: JunctionView }) {
  const diverged =
    junction.desired_signals.NORTH_SOUTH !== junction.actual_signals.NORTH_SOUTH ||
    junction.desired_signals.EAST_WEST !== junction.actual_signals.EAST_WEST;

  const nsScore = junction.scores.NORTH_SOUTH;
  const ewScore = junction.scores.EAST_WEST;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
            4-Way Bay Interlock Schematic
          </h2>
          <p className="text-xs text-slate-400">
            Desired vs Actual PLC signal telemetry & live corridor queues
          </p>
        </div>

        {diverged && (
          <div className="flex items-center gap-1.5 rounded-md border border-amber-500/50 bg-amber-950/60 px-2.5 py-1 text-xs font-medium text-amber-200">
            <AlertTriangle className="h-4 w-4 text-amber-400" />
            DESIRED / ACTUAL DIVERGENCE
          </div>
        )}
      </div>

      <div className="relative mx-auto grid max-w-2xl grid-cols-3 grid-rows-3 gap-2 rounded-xl border border-slate-800 bg-slate-950 p-3">
        <div className="flex flex-col justify-between rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            N/S Score
          </span>
          <div className="font-mono text-xl font-bold text-slate-100">{nsScore.total}</div>
          <div className="font-mono text-[10px] text-slate-400">
            Q:{nsScore.queueSize} W:{nsScore.priorityWeight} T:{nsScore.waitScore}
            {nsScore.starvationBoost > 0 ? ` +${nsScore.starvationBoost}` : ''}
          </div>
        </div>

        <div className="flex flex-col items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-800/70 p-2.5">
          <div className="text-[11px] font-bold tracking-wider text-slate-300">NORTH / SOUTH</div>
          <SignalLamp color={junction.desired_signals.NORTH_SOUTH} label="DESIRED" />
          <QueueBadges vehicles={junction.queues.NORTH_SOUTH} />
        </div>

        <div className="flex flex-col justify-between rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            E/W Score
          </span>
          <div className="font-mono text-xl font-bold text-slate-100">{ewScore.total}</div>
          <div className="font-mono text-[10px] text-slate-400">
            Q:{ewScore.queueSize} W:{ewScore.priorityWeight} T:{ewScore.waitScore}
            {ewScore.starvationBoost > 0 ? ` +${ewScore.starvationBoost}` : ''}
          </div>
        </div>

        <div className="flex flex-col items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-800/70 p-2.5">
          <div className="text-[11px] font-bold tracking-wider text-slate-300">EAST / WEST</div>
          <SignalLamp color={junction.desired_signals.EAST_WEST} label="DESIRED" />
          <QueueBadges vehicles={junction.queues.EAST_WEST} />
        </div>

        <div className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-slate-700 bg-slate-900 p-2 text-center">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Interlock Box
          </span>
          <span className="mt-1 font-mono text-sm font-bold text-slate-100">
            {junction.lightColor}
          </span>
          {junction.transitionRemainingMs !== null ? (
            <span className="mt-1 rounded bg-amber-500/20 px-2 py-0.5 font-mono text-xs font-bold text-amber-300">
              {(junction.transitionRemainingMs / 1000).toFixed(1)}s →{' '}
              {junction.pendingTargetPhase === 'NORTH_SOUTH' ? 'N/S' : 'E/W'}
            </span>
          ) : (
            <span className="mt-1 font-mono text-[11px] text-slate-400">
              Active: {junction.activePhase === 'NORTH_SOUTH' ? 'N/S' : 'E/W'}
            </span>
          )}
        </div>

        <div className="flex flex-col items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-800/70 p-2.5">
          <div className="text-[11px] font-bold tracking-wider text-slate-300">PLC E/W</div>
          <SignalLamp color={junction.actual_signals.EAST_WEST} label="ACTUAL" />
          <span className="font-mono text-[10px] text-slate-400">
            Wait: {ewScore.waitSeconds.toFixed(0)}s
          </span>
        </div>

        <div className="flex flex-col justify-between rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Sequence / TTL
          </span>
          <div className="font-mono text-xs text-slate-200">
            Last Seq: <span className="font-bold">#{junction.lastSequenceNo}</span>
          </div>
          <div className="font-mono text-[11px] text-slate-400">
            {junction.manualRemainingMs !== null
              ? `Manual TTL: ${Math.ceil(junction.manualRemainingMs / 1000)}s`
              : 'Manual TTL: —'}
          </div>
        </div>

        <div className="flex flex-col items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-800/70 p-2.5">
          <div className="text-[11px] font-bold tracking-wider text-slate-300">PLC N/S</div>
          <SignalLamp color={junction.actual_signals.NORTH_SOUTH} label="ACTUAL" />
          <span className="font-mono text-[10px] text-slate-400">
            Wait: {nsScore.waitSeconds.toFixed(0)}s
          </span>
        </div>

        <div className="flex flex-col justify-between rounded-lg border border-slate-800/80 bg-slate-900/60 p-2.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            State Sync
          </span>
          <div className="font-mono text-[11px] text-slate-300">
            D: {junction.desired_signals.NORTH_SOUTH[0]}/{junction.desired_signals.EAST_WEST[0]}
          </div>
          <div className="font-mono text-[11px] text-slate-300">
            A: {junction.actual_signals.NORTH_SOUTH[0]}/{junction.actual_signals.EAST_WEST[0]}
          </div>
        </div>
      </div>
    </div>
  );
}

