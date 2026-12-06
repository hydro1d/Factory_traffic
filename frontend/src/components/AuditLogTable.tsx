import { Filter, RotateCcw, ScrollText } from 'lucide-react';
import { AuditLogEntry } from '../types';

interface AuditLogTableProps {
  logs: AuditLogEntry[];
  filters: { event_type: string; direction: string; mode: string };
  onFilterChange: (next: { event_type: string; direction: string; mode: string }) => void;
}

const EVENT_TYPES = [
  '',
  'VEHICLE_ARRIVED',
  'VEHICLE_CLEARED',
  'PHASE_YELLOW',
  'PHASE_ALL_RED',
  'PHASE_GREEN',
  'MANUAL_GREEN_REQUEST',
  'RETURN_TO_AUTOMATIC',
  'MANUAL_OVERRIDE_EXPIRED',
  'EMERGENCY_PREEMPTION',
  'EMERGENCY_CLEARED',
  'SEQUENCE_OUT_OF_ORDER',
  'CONTROLLER_ACK',
  'CONTROLLER_NACK',
  'CONTROLLER_OFFLINE',
  'CONTROLLER_ACK_TIMEOUT',
  'SIGNAL_DIVERGENCE',
  'DEGRADED_RECOVERED',
  'SYSTEM_RECOVERY',
  'JUNCTION_CREATED',
];

function eventBadgeClass(eventType: string): string {
  if (eventType.includes('EMERGENCY')) return 'bg-rose-950/90 text-rose-300 border-rose-500/40';
  if (
    eventType.includes('NACK') ||
    eventType.includes('OFFLINE') ||
    eventType.includes('TIMEOUT') ||
    eventType.includes('DIVERGENCE')
  ) {
    return 'bg-red-950/90 text-red-300 border-red-500/40';
  }
  if (eventType.includes('YELLOW') || eventType.includes('OUT_OF_ORDER')) {
    return 'bg-amber-950/90 text-amber-300 border-amber-500/40';
  }
  if (eventType.includes('GREEN') || eventType.includes('RECOVERED') || eventType === 'CONTROLLER_ACK') {
    return 'bg-emerald-950/80 text-emerald-300 border-emerald-500/40';
  }
  if (eventType === 'SYSTEM_RECOVERY') return 'bg-cyan-950/90 text-cyan-300 border-cyan-500/40';
  return 'bg-slate-900 text-slate-300 border-slate-700';
}

export function AuditLogTable({ logs, filters, onFilterChange }: AuditLogTableProps) {
  const hasFilters = Boolean(filters.event_type || filters.direction || filters.mode);

  return (
    <div className="rounded-xl border border-slate-800/90 bg-slate-900/75 p-4 shadow-xl backdrop-blur">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ScrollText className="h-4 w-4 text-slate-300" />
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-200">
            Immutable Audit Log
          </h2>
          <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-400">
            {logs.length} entries
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Filter className="h-3.5 w-3.5 text-slate-400" />
          <select
            value={filters.event_type}
            onChange={(e) => onFilterChange({ ...filters, event_type: e.target.value })}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
          >
            <option value="">All Event Types</option>
            {EVENT_TYPES.filter(Boolean).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>

          <select
            value={filters.direction}
            onChange={(e) => onFilterChange({ ...filters, direction: e.target.value })}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
          >
            <option value="">All Directions</option>
            <option value="NORTH_SOUTH">NORTH_SOUTH</option>
            <option value="EAST_WEST">EAST_WEST</option>
            <option value="BOTH">BOTH</option>
          </select>

          <select
            value={filters.mode}
            onChange={(e) => onFilterChange({ ...filters, mode: e.target.value })}
            className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
          >
            <option value="">All Modes</option>
            <option value="AUTOMATIC">AUTOMATIC</option>
            <option value="MANUAL">MANUAL</option>
            <option value="EMERGENCY">EMERGENCY</option>
            <option value="DEGRADED">DEGRADED</option>
          </select>

          {hasFilters && (
            <button
              type="button"
              onClick={() => onFilterChange({ event_type: '', direction: '', mode: '' })}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-700"
            >
              <RotateCcw className="h-3 w-3" />
              Reset
            </button>
          )}
        </div>
      </div>

      <div className="max-h-80 overflow-auto rounded-lg border border-slate-800 bg-slate-950">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 z-10 bg-slate-900/95 text-[11px] uppercase tracking-wider text-slate-400 backdrop-blur">
            <tr>
              <th className="px-3 py-2">Time</th>
              <th className="px-3 py-2">Event</th>
              <th className="px-3 py-2">Direction</th>
              <th className="px-3 py-2">Mode</th>
              <th className="px-3 py-2">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center text-slate-500">
                  No audit records match the selected filters.
                </td>
              </tr>
            ) : (
              logs.map((row) => (
                <tr key={row.id} className="hover:bg-slate-900/50">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-400">
                    {new Date(row.timestamp).toLocaleTimeString()}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${eventBadgeClass(
                        row.event_type,
                      )}`}
                    >
                      {row.event_type}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-300">
                    {row.direction ?? '—'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                        row.mode === 'EMERGENCY'
                          ? 'bg-rose-950 text-rose-300'
                          : row.mode === 'DEGRADED'
                            ? 'bg-red-950 text-red-300'
                            : row.mode === 'MANUAL'
                              ? 'bg-amber-950 text-amber-300'
                              : 'bg-emerald-950 text-emerald-300'
                      }`}
                    >
                      {row.mode}
                    </span>
                  </td>
                  <td
                    title={JSON.stringify(row.details, null, 2)}
                    className="max-w-md truncate px-3 py-2 font-mono text-[11px] text-slate-400"
                  >
                    {JSON.stringify(row.details)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
