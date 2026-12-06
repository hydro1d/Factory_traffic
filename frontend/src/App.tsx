import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Cpu,
  Plus,
  RefreshCw,
  ShieldCheck,
  TrafficCone,
  X,
} from 'lucide-react';
import { createJunction, fetchAuditHistory, fetchJunctions } from './api';
import { AuditLogTable } from './components/AuditLogTable';
import { ControlPanel } from './components/ControlPanel';
import { IntersectionDiagram } from './components/IntersectionDiagram';
import { AuditLogEntry, ControllerStatus, JunctionView, Mode } from './types';

function ModeBadge({ mode }: { mode: Mode }) {
  const styles: Record<Mode, string> = {
    AUTOMATIC: 'border-emerald-500/50 bg-emerald-950/70 text-emerald-300',
    MANUAL: 'border-amber-500/50 bg-amber-950/70 text-amber-300',
    EMERGENCY: 'border-rose-500/70 bg-rose-950/80 text-rose-200 animate-pulse',
    DEGRADED: 'border-red-500/70 bg-red-950/80 text-red-200',
  };
  return (
    <span className={`rounded-md border px-2.5 py-1 font-mono text-xs font-bold ${styles[mode]}`}>
      MODE: {mode}
    </span>
  );
}

function ControllerBadge({ status }: { status: ControllerStatus }) {
  const ok = status === 'ONLINE';
  const pending = status === 'PENDING_ACK';
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-mono text-xs font-semibold ${
        ok
          ? 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300'
          : pending
            ? 'border-amber-500/40 bg-amber-950/50 text-amber-300'
            : 'border-red-500/50 bg-red-950/60 text-red-300'
      }`}
    >
      <Cpu className="h-3.5 w-3.5" />
      PLC: {status}
    </span>
  );
}

export function App() {
  const [junctions, setJunctions] = useState<JunctionView[]>([]);
  const [selectedId, setSelectedId] = useState<string>('JUNCTION_A');
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [filters, setFilters] = useState({ event_type: '', direction: '', mode: '' });
  const [loading, setLoading] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newJunctionId, setNewJunctionId] = useState('');
  const [newJunctionName, setNewJunctionName] = useState('');
  const [creating, setCreating] = useState(false);

  const refreshData = useCallback(async () => {
    try {
      const list = await fetchJunctions();
      setJunctions(list);
      setErrorBanner(null);

      const activeId = list.some((j) => j.id === selectedId) ? selectedId : list[0]?.id;
      if (activeId) {
        if (activeId !== selectedId) setSelectedId(activeId);
        const history = await fetchAuditHistory(activeId, filters);
        setLogs(history);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Failed to reach backend API');
    } finally {
      setLoading(false);
    }
  }, [selectedId, filters]);

  useEffect(() => {
    void refreshData();
    const timer = setInterval(() => {
      void refreshData();
    }, 1000);
    return () => clearInterval(timer);
  }, [refreshData]);

  const activeJunction = junctions.find((j) => j.id === selectedId) ?? junctions[0] ?? null;

  const handleCreateJunction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newJunctionId.trim()) return;
    setCreating(true);
    try {
      const created = await createJunction(newJunctionId.trim().toUpperCase(), newJunctionName);
      setSelectedId(created.id);
      setNewJunctionId('');
      setNewJunctionName('');
      setShowCreateForm(false);
      await refreshData();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Could not create junction');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/90 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-sky-500/40 bg-sky-950/60">
              <TrafficCone className="h-5 w-5 text-sky-400" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-100">
                Factory Floor Traffic & Bay Interlock Console
              </h1>
              <p className="text-xs text-slate-400">
                Deterministic Interlock Engine · 1s Telemetry Poll
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedId}
              onChange={(e) => setSelectedId(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs font-semibold text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              {junctions.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.id} ({j.mode})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:bg-slate-700"
            >
              <Plus className="h-3.5 w-3.5" />
              New Junction
            </button>

            <button
              type="button"
              onClick={() => void refreshData()}
              title="Force Refresh"
              className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-4 p-4">
        {errorBanner && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-red-500/60 bg-red-950/70 px-4 py-2.5 text-xs text-red-100">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-red-400" />
              <span>{errorBanner}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="rounded p-0.5 text-red-300 hover:bg-red-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {showCreateForm && (
          <form
            onSubmit={(e) => void handleCreateJunction(e)}
            className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-800 bg-slate-900 p-4"
          >
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                Junction ID (e.g. JUNCTION_B)
              </label>
              <input
                type="text"
                required
                value={newJunctionId}
                onChange={(e) => setNewJunctionId(e.target.value)}
                placeholder="JUNCTION_B"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100"
              />
            </div>
            <div className="flex-1 min-w-[200px]">
              <label className="mb-1 block text-[11px] font-medium text-slate-400">
                Display Name (optional)
              </label>
              <input
                type="text"
                value={newJunctionName}
                onChange={(e) => setNewJunctionName(e.target.value)}
                placeholder="Bay B Automated Pallet Crossing"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
              />
            </div>
            <button
              type="submit"
              disabled={creating}
              className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {creating ? 'Creating...' : 'Create Junction'}
            </button>
          </form>
        )}

        {loading && !activeJunction ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center text-sm text-slate-400">
            Connecting to Factory Interlock Backend...
          </div>
        ) : activeJunction ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/80 px-4 py-3">
              <div className="flex items-center gap-3">
                <ShieldCheck className="h-5 w-5 text-sky-400" />
                <div>
                  <div className="font-mono text-sm font-bold text-slate-100">
                    {activeJunction.id}
                  </div>
                  <div className="text-xs text-slate-400">{activeJunction.name}</div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <ModeBadge mode={activeJunction.mode} />
                <ControllerBadge status={activeJunction.controllerStatus} />
                {activeJunction.degradedReason && (
                  <span className="rounded-md border border-red-500/40 bg-red-950/60 px-2.5 py-1 font-mono text-[11px] text-red-200">
                    {activeJunction.degradedReason}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="space-y-4 lg:col-span-7">
                <IntersectionDiagram junction={activeJunction} />
                <AuditLogTable logs={logs} filters={filters} onFilterChange={setFilters} />
              </div>

              <div className="lg:col-span-5">
                <ControlPanel
                  junction={activeJunction}
                  onRefresh={refreshData}
                  onError={(msg) => setErrorBanner(msg)}
                />
              </div>
            </div>
          </>
        ) : (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center text-sm text-slate-400">
            No junctions available.
          </div>
        )}
      </main>
    </div>
  );
}

export default App;

