import {
  AlertTriangle,
  ArrowDownUp,
  ArrowLeftRight,
  Car,
  CheckCircle2,
  Flame,
  Forklift,
  Timer,
  Truck,
} from 'lucide-react';
import { DirectionLight, JunctionView, QueuedVehicle, VehicleType } from '../types';

function SignalHead({
  color,
  orientation = 'horizontal',
  label,
}: {
  color: DirectionLight;
  orientation?: 'horizontal' | 'vertical';
  label: string;
}) {
  const isRed = color === 'RED';
  const isYellow = color === 'YELLOW';
  const isGreen = color === 'GREEN';

  return (
    <div className="flex flex-col items-center gap-1 rounded-lg border border-slate-700/90 bg-slate-950/95 px-2 py-1.5 shadow-xl">
      <span className="font-mono text-[9px] font-bold tracking-widest text-slate-400">{label}</span>
      <div className={`flex ${orientation === 'vertical' ? 'flex-col' : 'flex-row'} gap-1.5`}>
        <span
          className={`h-3 w-3 rounded-full border transition-all ${
            isRed
              ? 'border-red-200 bg-red-500 shadow-[0_0_12px_rgba(239,68,68,0.95)]'
              : 'border-slate-800 bg-slate-900'
          }`}
        />
        <span
          className={`h-3 w-3 rounded-full border transition-all ${
            isYellow
              ? 'border-amber-100 bg-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.95)]'
              : 'border-slate-800 bg-slate-900'
          }`}
        />
        <span
          className={`h-3 w-3 rounded-full border transition-all ${
            isGreen
              ? 'border-emerald-100 bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.95)]'
              : 'border-slate-800 bg-slate-900'
          }`}
        />
      </div>
    </div>
  );
}

function VehicleIcon({ type }: { type: VehicleType }) {
  if (type === 'EMERGENCY') return <Flame className="h-3 w-3 text-rose-400" />;
  if (type === 'TRUCK') return <Truck className="h-3 w-3 text-sky-400" />;
  if (type === 'FORKLIFT') return <Forklift className="h-3 w-3 text-amber-400" />;
  return <Car className="h-3 w-3 text-slate-300" />;
}

function QueueBay({
  title,
  vehicles,
  scoreTotal,
  priorityWeight,
  waitSeconds,
  starvationBoost,
}: {
  title: string;
  vehicles: QueuedVehicle[];
  scoreTotal: number;
  priorityWeight: number;
  waitSeconds: number;
  starvationBoost: number;
}) {
  return (
    <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/90 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-[11px] font-bold tracking-wider text-slate-300">
          {title}
        </span>
        <span
          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
            starvationBoost > 0
              ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40'
              : 'bg-slate-800 text-slate-300'
          }`}
        >
          Score {scoreTotal}
        </span>
      </div>

      <div className="my-2 flex min-h-[30px] flex-wrap items-center gap-1">
        {vehicles.length === 0 ? (
          <span className="font-mono text-[11px] text-slate-600">Lane clear (0 queued)</span>
        ) : (
          <>
            {vehicles.slice(0, 6).map((v) => (
              <span
                key={v.vehicle_id}
                title={`${v.vehicle_type} · ${v.vehicle_id}`}
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                  v.vehicle_type === 'EMERGENCY'
                    ? 'border-rose-500/60 bg-rose-950/80 text-rose-200 animate-pulse'
                    : 'border-slate-700/80 bg-slate-900 text-slate-200'
                }`}
              >
                <VehicleIcon type={v.vehicle_type} />
                {v.vehicle_type === 'EMPLOYEE_VEHICLE' ? 'EMP' : v.vehicle_type.slice(0, 4)}
              </span>
            ))}
            {vehicles.length > 6 && (
              <span className="font-mono text-[10px] text-slate-400">+{vehicles.length - 6}</span>
            )}
          </>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-slate-800/80 pt-1.5 font-mono text-[10px] text-slate-400">
        <span>
          Q:{vehicles.length} · Wt:{priorityWeight}
        </span>
        <span className={starvationBoost > 0 ? 'font-bold text-amber-300' : ''}>
          Wait: {waitSeconds.toFixed(0)}s{starvationBoost > 0 ? ' (STARVED +200)' : ''}
        </span>
      </div>
    </div>
  );
}

export function IntersectionDiagram({ junction }: { junction: JunctionView }) {
  const diverged =
    junction.desired_signals.NORTH_SOUTH !== junction.actual_signals.NORTH_SOUTH ||
    junction.desired_signals.EAST_WEST !== junction.actual_signals.EAST_WEST;

  const nsScore = junction.scores.NORTH_SOUTH;
  const ewScore = junction.scores.EAST_WEST;

  const totalTransitionMs = junction.lightColor === 'YELLOW' ? 5000 : 2000;
  const transitionPct =
    junction.transitionRemainingMs !== null
      ? Math.min(100, Math.max(0, (junction.transitionRemainingMs / totalTransitionMs) * 100))
      : 0;

  const nsColor = junction.desired_signals.NORTH_SOUTH;
  const ewColor = junction.desired_signals.EAST_WEST;

  return (
    <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 shadow-xl backdrop-blur">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-200">
            Live Bay Intersection Schematic
          </h2>
          <p className="text-xs text-slate-400">
            Top-down interlock geometry, clearance timer, and PLC state parity
          </p>
        </div>

        {diverged ? (
          <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/60 bg-amber-950/70 px-3 py-1 text-xs font-semibold text-amber-200 animate-pulse">
            <AlertTriangle className="h-4 w-4 text-amber-400" />
            DESIRED / ACTUAL DIVERGENCE
          </div>
        ) : (
          <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-950/40 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            PLC Parity Synced
          </div>
        )}
      </div>

      {/* Top-down 4-way intersection canvas */}
      <div className="relative mx-auto overflow-hidden rounded-xl border border-slate-800 bg-slate-950 p-4">
        <div className="relative mx-auto grid h-[300px] max-w-xl grid-cols-3 grid-rows-3">
          {/* Quadrant corners (factory floor bay pads) */}
          <div className="flex items-start justify-start rounded-tl-lg border-b-2 border-r-2 border-slate-700/70 bg-slate-900/50 p-2.5">
            <div className="rounded border border-slate-800 bg-slate-950/80 px-2 py-1">
              <div className="font-mono text-[9px] uppercase tracking-wider text-slate-500">
                Bay Pad NW
              </div>
              <div className="font-mono text-[11px] font-semibold text-slate-300">
                Seq #{junction.lastSequenceNo}
              </div>
            </div>
          </div>

          {/* North Road Approach */}
          <div className="relative flex flex-col items-center justify-between border-b-2 border-dashed border-amber-400/50 bg-slate-800/55 px-2 py-2">
            <div className="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 border-l-2 border-dashed border-amber-400/35" />
            <div className="z-10 flex items-center gap-1 rounded bg-slate-950/90 px-2 py-0.5 font-mono text-[10px] font-bold text-slate-200">
              <ArrowDownUp className="h-3 w-3 text-sky-400" />
              N / S ({junction.queues.NORTH_SOUTH.length})
            </div>
            <div className="z-10">
              <SignalHead color={nsColor} label="N/S" />
            </div>
          </div>

          <div className="flex items-start justify-end rounded-tr-lg border-b-2 border-l-2 border-slate-700/70 bg-slate-900/50 p-2.5">
            <div className="rounded border border-slate-800 bg-slate-950/80 px-2 py-1 text-right">
              <div className="font-mono text-[9px] uppercase tracking-wider text-slate-500">
                Manual TTL
              </div>
              <div className="font-mono text-[11px] font-semibold text-amber-300">
                {junction.manualRemainingMs !== null
                  ? `${Math.ceil(junction.manualRemainingMs / 1000)}s`
                  : '—'}
              </div>
            </div>
          </div>

          {/* West Road Approach */}
          <div className="relative flex items-center justify-between border-r-2 border-dashed border-amber-400/50 bg-slate-800/55 px-2.5 py-2">
            <div className="pointer-events-none absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 border-t-2 border-dashed border-amber-400/35" />
            <div className="z-10 flex items-center gap-1 rounded bg-slate-950/90 px-2 py-0.5 font-mono text-[10px] font-bold text-slate-200">
              <ArrowLeftRight className="h-3 w-3 text-sky-400" />
              E / W ({junction.queues.EAST_WEST.length})
            </div>
            <div className="z-10">
              <SignalHead color={ewColor} orientation="vertical" label="E/W" />
            </div>
          </div>

          {/* Center Interlock Conflict Zone */}
          <div
            className={`relative flex flex-col items-center justify-center p-2 text-center transition-colors ${
              junction.lightColor === 'ALL_RED'
                ? 'bg-red-950/45'
                : junction.lightColor === 'YELLOW'
                  ? 'bg-amber-950/35'
                  : 'bg-slate-800/80'
            }`}
          >
            <span className="font-mono text-[9px] font-bold uppercase tracking-widest text-slate-400">
              Interlock Box
            </span>
            <span
              className={`mt-1 font-mono text-sm font-extrabold tracking-wide ${
                junction.lightColor === 'GREEN'
                  ? 'text-emerald-400'
                  : junction.lightColor === 'YELLOW'
                    ? 'text-amber-300'
                    : 'text-red-400'
              }`}
            >
              {junction.lightColor}
            </span>

            {junction.transitionRemainingMs !== null ? (
              <div className="mt-1.5 w-full max-w-[116px]">
                <div className="flex items-center justify-center gap-1 font-mono text-[10px] font-bold text-amber-200">
                  <Timer className="h-3 w-3" />
                  {(junction.transitionRemainingMs / 1000).toFixed(1)}s →{' '}
                  {junction.pendingTargetPhase === 'NORTH_SOUTH' ? 'N/S' : 'E/W'}
                </div>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-900">
                  <div
                    className={`h-full transition-all duration-300 ${
                      junction.lightColor === 'YELLOW' ? 'bg-amber-400' : 'bg-red-500'
                    }`}
                    style={{ width: `${transitionPct}%` }}
                  />
                </div>
              </div>
            ) : (
              <span className="mt-1 rounded bg-slate-950/80 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                Active: {junction.activePhase === 'NORTH_SOUTH' ? 'NORTH / SOUTH' : 'EAST / WEST'}
              </span>
            )}
          </div>

          {/* East Road Exit / PLC Actual Mirror */}
          <div className="relative flex items-center justify-between border-l-2 border-dashed border-amber-400/50 bg-slate-800/55 px-2.5 py-2">
            <div className="pointer-events-none absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 border-t-2 border-dashed border-amber-400/35" />
            <div className="z-10">
              <SignalHead
                color={junction.actual_signals.EAST_WEST}
                orientation="vertical"
                label="PLC"
              />
            </div>
            <span className="z-10 rounded bg-slate-950/90 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
              E/W Actual
            </span>
          </div>

          <div className="flex items-end justify-start rounded-bl-lg border-r-2 border-t-2 border-slate-700/70 bg-slate-900/50 p-2.5">
            <div className="rounded border border-slate-800 bg-slate-950/80 px-2 py-1 font-mono text-[10px]">
              <div className="text-slate-500">DESIRED</div>
              <div className="font-bold text-slate-200">
                NS:{junction.desired_signals.NORTH_SOUTH} · EW:{junction.desired_signals.EAST_WEST}
              </div>
            </div>
          </div>

          {/* South Road Exit / PLC Actual Mirror */}
          <div className="relative flex flex-col items-center justify-between border-t-2 border-dashed border-amber-400/50 bg-slate-800/55 px-2 py-2">
            <div className="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 border-l-2 border-dashed border-amber-400/35" />
            <div className="z-10">
              <SignalHead color={junction.actual_signals.NORTH_SOUTH} label="PLC" />
            </div>
            <span className="z-10 rounded bg-slate-950/90 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
              N/S Actual
            </span>
          </div>

          <div className="flex items-end justify-end rounded-br-lg border-l-2 border-t-2 border-slate-700/70 bg-slate-900/50 p-2.5 text-right">
            <div className="rounded border border-slate-800 bg-slate-950/80 px-2 py-1 font-mono text-[10px]">
              <div className="text-slate-500">ACTUAL PLC</div>
              <div className={`font-bold ${diverged ? 'text-amber-300' : 'text-emerald-300'}`}>
                NS:{junction.actual_signals.NORTH_SOUTH} · EW:{junction.actual_signals.EAST_WEST}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Corridor Queue & Deterministic Score Comparison */}
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <QueueBay
          title="NORTH / SOUTH BAY QUEUE"
          vehicles={junction.queues.NORTH_SOUTH}
          scoreTotal={nsScore.total}
          priorityWeight={nsScore.priorityWeight}
          waitSeconds={nsScore.waitSeconds}
          starvationBoost={nsScore.starvationBoost}
        />
        <QueueBay
          title="EAST / WEST BAY QUEUE"
          vehicles={junction.queues.EAST_WEST}
          scoreTotal={ewScore.total}
          priorityWeight={ewScore.priorityWeight}
          waitSeconds={ewScore.waitSeconds}
          starvationBoost={ewScore.starvationBoost}
        />
      </div>
    </div>
  );
}
