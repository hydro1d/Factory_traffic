import {
  JunctionEngine,
  JunctionTimerCoordinator,
} from '../domain/JunctionEngine.js';
import {
  ControllerAckType,
  EngineTransitionResult,
  JunctionState,
  OperatorCommand,
  PhaseScoreBreakdown,
  ScheduledTimer,
  SignalPair,
  SignalPhase,
  TelemetryEvent,
} from '../domain/types.js';
import { ControllerAdapter, ControllerCallbacks } from './ControllerAdapter.js';
import { AuditLogRow, AuditQueryFilter, TrafficDatabase } from './db.js';
import { JunctionLock } from './JunctionLock.js';

export interface EnrichedJunctionView extends JunctionState {
  scores: Record<SignalPhase, PhaseScoreBreakdown>;
  transitionRemainingMs: number | null;
  manualRemainingMs: number | null;
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class DuplicateResourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DuplicateResourceError';
  }
}

export class JunctionService {
  readonly db: TrafficDatabase;
  readonly engine: JunctionEngine;
  readonly lock: JunctionLock;
  readonly timers: JunctionTimerCoordinator;
  readonly controller: ControllerAdapter;

  private schedulerInterval: ReturnType<typeof setInterval> | null = null;
  private isStopped = false;

  constructor(options: {
    db: TrafficDatabase;
    engine?: JunctionEngine;
    lock?: JunctionLock;
    timers?: JunctionTimerCoordinator;
    controller?: ControllerAdapter;
  }) {
    this.db = options.db;
    this.engine = options.engine ?? new JunctionEngine();
    this.lock = options.lock ?? new JunctionLock();
    this.timers = options.timers ?? new JunctionTimerCoordinator();
    this.controller = options.controller ?? new ControllerAdapter(3000, 60);
  }

  async bootstrap(): Promise<void> {
    this.isStopped = false;
    const nowMs = Date.now();

    if (this.db.countJunctions() === 0) {
      const seed = this.engine.createInitialState(
        'JUNCTION_A',
        'Junction A — Main Conveyor Crossing',
        nowMs,
      );
      this.db.insertJunction(seed, [
        {
          junction_id: seed.id,
          event_type: 'JUNCTION_CREATED',
          direction: 'BOTH',
          mode: seed.mode,
          details: { seeded: true, name: seed.name },
          timestamp: nowMs,
        },
      ]);
    }

    const junctions = this.db.getAllJunctions();
    for (const junction of junctions) {
      await this.lock.withJunctionLock(junction.id, async () => {
        const latest = this.db.getJunction(junction.id);
        if (!latest) return;

        this.controller.setLinkProfile(
          latest.id,
          latest.controllerStatus === 'OFFLINE' ? 'OFFLINE' : 'AUTO_ACK',
        );

        const recovery = this.engine.recoverOnStartup(latest, Date.now());
        this.commitAndSchedule(recovery);
      });
    }
  }

  startSchedulerLoop(intervalMs = 1000): void {
    if (this.schedulerInterval) return;
    this.schedulerInterval = setInterval(() => {
      void this.tickAutomaticSchedulers();
    }, intervalMs);
    if (typeof this.schedulerInterval.unref === 'function') {
      this.schedulerInterval.unref();
    }
  }

  stop(): void {
    this.isStopped = true;
    if (this.schedulerInterval) {
      clearInterval(this.schedulerInterval);
      this.schedulerInterval = null;
    }
    this.timers.clearAll();
    this.controller.clearAll();
  }

  listJunctions(): EnrichedJunctionView[] {
    const nowMs = Date.now();
    return this.db.getAllJunctions().map((j) => this.enrich(j, nowMs));
  }

  getJunction(id: string): EnrichedJunctionView {
    const junction = this.db.getJunction(id);
    if (!junction) {
      throw new NotFoundError(`Junction '${id}' not found.`);
    }
    return this.enrich(junction, Date.now());
  }

  async createJunction(id: string, name?: string): Promise<EnrichedJunctionView> {
    return this.lock.withJunctionLock(id, async () => {
      if (this.db.getJunction(id)) {
        throw new DuplicateResourceError(`Junction '${id}' already exists.`);
      }
      const nowMs = Date.now();
      const created = this.engine.createInitialState(id, name ?? id, nowMs);
      this.db.insertJunction(created, [
        {
          junction_id: created.id,
          event_type: 'JUNCTION_CREATED',
          direction: 'BOTH',
          mode: created.mode,
          details: { seeded: false, name: created.name },
          timestamp: nowMs,
        },
      ]);
      this.controller.setLinkProfile(id, 'AUTO_ACK');
      return this.enrich(created, nowMs);
    });
  }

  async handleTelemetry(event: TelemetryEvent): Promise<{
    status: 'PROCESSED' | 'DUPLICATE_IGNORED';
    event_id: string;
    junction_id: string;
    warnings?: string[];
    junction?: EnrichedJunctionView;
  }> {
    return this.lock.withJunctionLock(event.junction_id, async () => {
      const current = this.db.getJunction(event.junction_id);
      if (!current) {
        throw new NotFoundError(`Junction '${event.junction_id}' not found.`);
      }

      if (this.db.hasProcessedEvent(event.event_id)) {
        return {
          status: 'DUPLICATE_IGNORED',
          event_id: event.event_id,
          junction_id: event.junction_id,
        };
      }

      const nowMs = Date.now();
      const result = this.engine.applyTelemetryEvent(current, event, nowMs);
      this.commitAndSchedule(result, {
        event_id: event.event_id,
        junction_id: event.junction_id,
        event_type: event.event_type,
        sequence_no: event.sequence_no,
        processed_at: nowMs,
      });

      return {
        status: 'PROCESSED',
        event_id: event.event_id,
        junction_id: event.junction_id,
        warnings: result.warnings,
        junction: this.enrich(result.state, nowMs),
      };
    });
  }

  async handleCommand(
    junctionId: string,
    command: OperatorCommand,
  ): Promise<EnrichedJunctionView> {
    return this.lock.withJunctionLock(junctionId, async () => {
      const current = this.db.getJunction(junctionId);
      if (!current) {
        throw new NotFoundError(`Junction '${junctionId}' not found.`);
      }
      const nowMs = Date.now();
      const result = this.engine.applyCommand(current, command, nowMs);
      this.commitAndSchedule(result);
      return this.enrich(result.state, nowMs);
    });
  }

  async handleControllerAck(params: {
    junction_id: string;
    status: ControllerAckType;
    delay_ms?: number;
    actual_signals?: SignalPair;
    reason?: string;
  }): Promise<EnrichedJunctionView> {
    return this.lock.withJunctionLock(params.junction_id, async () => {
      const current = this.db.getJunction(params.junction_id);
      if (!current) {
        throw new NotFoundError(`Junction '${params.junction_id}' not found.`);
      }

      const nowMs = Date.now();
      if (params.status === 'DELAYED_ACK') {
        const delayMs = params.delay_ms ?? 4500;
        const next: JunctionState = {
          ...current,
          controllerStatus: 'PENDING_ACK',
        };
        const ackGen = this.controller.simulateDelayedAck(
          params.junction_id,
          current.desired_signals,
          delayMs,
          this.controllerCallbacks(),
        );
        next.ackGeneration = ackGen;

        this.db.commitTransition({
          state: next,
          auditEntries: [
            {
              junction_id: params.junction_id,
              event_type: 'CONTROLLER_DELAYED_ACK_ARMED',
              direction: 'BOTH',
              mode: next.mode,
              details: { delay_ms: delayMs, ack_generation: ackGen },
              timestamp: nowMs,
            },
          ],
        });
        return this.enrich(next, nowMs);
      }

      this.controller.cancelPending(params.junction_id);
      if (params.status === 'ACK') {
        this.controller.setLinkProfile(params.junction_id, 'AUTO_ACK');
      } else if (params.status === 'OFFLINE' || params.status === 'NACK') {
        // Latch faulted link profile so the fail-safe ALL_RED command cannot auto-recover itself.
        this.controller.setLinkProfile(params.junction_id, 'OFFLINE');
      }

      const result = this.engine.applyControllerFeedback(
        current,
        {
          status: params.status,
          actual_signals: params.actual_signals,
          reason: params.reason,
        },
        nowMs,
      );
      this.commitAndSchedule(result);
      return this.enrich(result.state, nowMs);
    });
  }

  getHistory(junctionId: string, filter: AuditQueryFilter): AuditLogRow[] {
    if (!this.db.getJunction(junctionId)) {
      throw new NotFoundError(`Junction '${junctionId}' not found.`);
    }
    return this.db.getAuditLogs(junctionId, filter);
  }

  private async tickAutomaticSchedulers(): Promise<void> {
    if (this.isStopped) return;
    const junctions = this.db.getAllJunctions();
    for (const j of junctions) {
      if (j.mode !== 'AUTOMATIC' || j.lightColor !== 'GREEN') continue;
      await this.lock.withJunctionLock(j.id, async () => {
        if (this.isStopped) return;
        const latest = this.db.getJunction(j.id);
        if (!latest) return;
        const res = this.engine.evaluateScheduler(latest, Date.now());
        if (res) {
          this.commitAndSchedule(res);
        }
      });
    }
  }

  private commitAndSchedule(
    result: EngineTransitionResult,
    processedEvent?: {
      event_id: string;
      junction_id: string;
      event_type: string;
      sequence_no: number;
      processed_at: number;
    },
  ): void {
    this.db.commitTransition({
      state: result.state,
      auditEntries: result.auditEntries,
      processedEvent,
    });

    if (this.isStopped) return;

    for (const timer of result.scheduledTimers) {
      this.scheduleDomainTimer(result.state.id, timer);
    }

    if (result.signalsChanged) {
      this.controller.dispatchSignals(
        result.state.id,
        result.state.desired_signals,
        this.controllerCallbacks(),
      );
    }
  }

  private scheduleDomainTimer(junctionId: string, timer: ScheduledTimer): void {
    this.timers.schedule(junctionId, timer, (fired) => {
      if (this.isStopped) return;
      void this.lock.withJunctionLock(junctionId, async () => {
        if (this.isStopped) return;
        const latest = this.db.getJunction(junctionId);
        if (!latest) return;
        const nowMs = Date.now();
        const res =
          fired.kind === 'CLEARANCE_STEP'
            ? this.engine.advanceTransition(latest, fired.generation, nowMs)
            : this.engine.expireManualOverride(latest, fired.generation, nowMs);
        if (res) {
          this.commitAndSchedule(res);
        }
      });
    });
  }

  private controllerCallbacks(): ControllerCallbacks {
    return {
      onAckTimeout: (junctionId, ackGen) => {
        if (this.isStopped) return;
        this.controller.setLinkProfile(junctionId, 'OFFLINE');
        void this.lock.withJunctionLock(junctionId, async () => {
          if (this.isStopped) return;
          const latest = this.db.getJunction(junctionId);
          if (!latest) return;
          const res = this.engine.applyControllerFeedback(
            latest,
            {
              status: 'ACK_TIMEOUT',
              reason: `Controller ACK watchdog expired (generation ${ackGen})`,
            },
            Date.now(),
          );
          this.commitAndSchedule(res);
        });
      },
      onSimulatedAck: (junctionId, ackGen, signals) => {
        if (this.isStopped) return;
        void this.lock.withJunctionLock(junctionId, async () => {
          if (this.isStopped) return;
          const latest = this.db.getJunction(junctionId);
          if (!latest) return;

          const currentGen = this.controller.getGeneration(junctionId);
          if (ackGen < currentGen) {
            // Stale delayed ACK arriving after watchdog already failed-safe to DEGRADED.
            this.db.commitTransition({
              state: latest,
              auditEntries: [
                {
                  junction_id: junctionId,
                  event_type: 'STALE_DELAYED_ACK_IGNORED',
                  direction: 'BOTH',
                  mode: latest.mode,
                  details: { stale_ack_generation: ackGen, current_generation: currentGen },
                  timestamp: Date.now(),
                },
              ],
            });
            return;
          }

          const res = this.engine.applyControllerFeedback(
            latest,
            { status: 'ACK', actual_signals: signals },
            Date.now(),
          );
          this.commitAndSchedule(res);
        });
      },
    };
  }

  private enrich(state: JunctionState, nowMs: number): EnrichedJunctionView {
    return {
      ...state,
      scores: this.engine.getScores(state, nowMs),
      transitionRemainingMs:
        state.transitionEndsAt !== null ? Math.max(0, state.transitionEndsAt - nowMs) : null,
      manualRemainingMs:
        state.manualExpiresAt !== null ? Math.max(0, state.manualExpiresAt - nowMs) : null,
    };
  }
}
