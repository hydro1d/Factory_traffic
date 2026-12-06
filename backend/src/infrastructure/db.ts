import Database from 'better-sqlite3';
import {
  AuditEntryDraft,
  ControllerStatus,
  JunctionState,
  LightColor,
  Mode,
  QueuedVehicle,
  SignalPair,
  SignalPhase,
} from '../domain/types.js';

export interface AuditLogRow {
  id: number;
  junction_id: string;
  event_type: string;
  direction: string | null;
  mode: Mode;
  details: Record<string, unknown>;
  timestamp: number;
}

export interface AuditQueryFilter {
  event_type?: string;
  direction?: string;
  mode?: string;
  limit?: number;
}

export interface ProcessedEventRecord {
  event_id: string;
  junction_id: string;
  event_type: string;
  sequence_no: number;
  processed_at: number;
}

interface RawJunctionRow {
  id: string;
  name: string;
  mode: Mode;
  active_phase: SignalPhase;
  light_color: LightColor;
  pending_target_phase: SignalPhase | null;
  desired_signals_json: string;
  actual_signals_json: string;
  controller_status: ControllerStatus;
  queues_json: string;
  phase_started_at: number;
  last_green_at_json: string;
  transition_ends_at: number | null;
  manual_expires_at: number | null;
  timer_generation: number;
  ack_generation: number;
  last_sequence_no: number;
  emergency_direction: SignalPhase | null;
  degraded_reason: string | null;
}

interface RawAuditRow {
  id: number;
  junction_id: string;
  event_type: string;
  direction: string | null;
  mode: Mode;
  details_json: string;
  timestamp: number;
}

export class TrafficDatabase {
  readonly db: Database.Database;

  constructor(dbPath = 'factory_traffic.db') {
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS junctions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        mode TEXT NOT NULL,
        active_phase TEXT NOT NULL,
        light_color TEXT NOT NULL,
        pending_target_phase TEXT,
        desired_signals_json TEXT NOT NULL,
        actual_signals_json TEXT NOT NULL,
        controller_status TEXT NOT NULL,
        queues_json TEXT NOT NULL,
        phase_started_at INTEGER NOT NULL,
        last_green_at_json TEXT NOT NULL,
        transition_ends_at INTEGER,
        manual_expires_at INTEGER,
        timer_generation INTEGER NOT NULL,
        ack_generation INTEGER NOT NULL,
        last_sequence_no INTEGER NOT NULL,
        emergency_direction TEXT,
        degraded_reason TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS processed_events (
        event_id TEXT PRIMARY KEY,
        junction_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        sequence_no INTEGER NOT NULL,
        processed_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        junction_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        direction TEXT,
        mode TEXT NOT NULL,
        details_json TEXT NOT NULL,
        timestamp INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_junction_ts
        ON audit_logs (junction_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_filters
        ON audit_logs (junction_id, event_type, direction, mode);
    `);
  }

  countJunctions(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS cnt FROM junctions').get() as { cnt: number };
    return row.cnt;
  }

  getAllJunctions(): JunctionState[] {
    const rows = this.db.prepare('SELECT * FROM junctions ORDER BY id ASC').all() as RawJunctionRow[];
    return rows.map((row) => this.rowToState(row));
  }

  getJunction(id: string): JunctionState | null {
    const row = this.db.prepare('SELECT * FROM junctions WHERE id = ?').get(id) as
      | RawJunctionRow
      | undefined;
    return row ? this.rowToState(row) : null;
  }

  hasProcessedEvent(eventId: string): boolean {
    const row = this.db
      .prepare('SELECT 1 FROM processed_events WHERE event_id = ?')
      .get(eventId);
    return row !== undefined;
  }

  insertJunction(state: JunctionState, auditEntries: AuditEntryDraft[] = []): void {
    const tx = this.db.transaction(() => {
      this.upsertJunctionRow(state);
      this.insertAuditRows(auditEntries);
    });
    tx();
  }

  /**
   * Atomically commits updated junction state, optional idempotency event record,
   * and immutable audit entries in a single SQLite transaction.
   */
  commitTransition(params: {
    state: JunctionState;
    auditEntries: AuditEntryDraft[];
    processedEvent?: ProcessedEventRecord;
  }): void {
    const tx = this.db.transaction(() => {
      this.upsertJunctionRow(params.state);
      if (params.processedEvent) {
        this.db
          .prepare(
            `INSERT INTO processed_events (event_id, junction_id, event_type, sequence_no, processed_at)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(
            params.processedEvent.event_id,
            params.processedEvent.junction_id,
            params.processedEvent.event_type,
            params.processedEvent.sequence_no,
            params.processedEvent.processed_at,
          );
      }
      this.insertAuditRows(params.auditEntries);
    });
    tx();
  }

  getAuditLogs(junctionId: string, filter: AuditQueryFilter = {}): AuditLogRow[] {
    const clauses = ['junction_id = ?'];
    const params: unknown[] = [junctionId];

    if (filter.event_type) {
      clauses.push('event_type = ?');
      params.push(filter.event_type);
    }
    if (filter.direction) {
      clauses.push('direction = ?');
      params.push(filter.direction);
    }
    if (filter.mode) {
      clauses.push('mode = ?');
      params.push(filter.mode);
    }

    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
    params.push(limit);

    const sql = `
      SELECT id, junction_id, event_type, direction, mode, details_json, timestamp
      FROM audit_logs
      WHERE ${clauses.join(' AND ')}
      ORDER BY id DESC
      LIMIT ?
    `;

    const rows = this.db.prepare(sql).all(...params) as RawAuditRow[];
    return rows.map((row) => ({
      id: row.id,
      junction_id: row.junction_id,
      event_type: row.event_type,
      direction: row.direction,
      mode: row.mode,
      details: JSON.parse(row.details_json) as Record<string, unknown>,
      timestamp: row.timestamp,
    }));
  }

  close(): void {
    this.db.close();
  }

  private upsertJunctionRow(state: JunctionState): void {
    this.db
      .prepare(
        `INSERT INTO junctions (
          id, name, mode, active_phase, light_color, pending_target_phase,
          desired_signals_json, actual_signals_json, controller_status, queues_json,
          phase_started_at, last_green_at_json, transition_ends_at, manual_expires_at,
          timer_generation, ack_generation, last_sequence_no, emergency_direction,
          degraded_reason, updated_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?, ?, ?,
          ?, ?
        )
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          mode = excluded.mode,
          active_phase = excluded.active_phase,
          light_color = excluded.light_color,
          pending_target_phase = excluded.pending_target_phase,
          desired_signals_json = excluded.desired_signals_json,
          actual_signals_json = excluded.actual_signals_json,
          controller_status = excluded.controller_status,
          queues_json = excluded.queues_json,
          phase_started_at = excluded.phase_started_at,
          last_green_at_json = excluded.last_green_at_json,
          transition_ends_at = excluded.transition_ends_at,
          manual_expires_at = excluded.manual_expires_at,
          timer_generation = excluded.timer_generation,
          ack_generation = excluded.ack_generation,
          last_sequence_no = excluded.last_sequence_no,
          emergency_direction = excluded.emergency_direction,
          degraded_reason = excluded.degraded_reason,
          updated_at = excluded.updated_at`,
      )
      .run(
        state.id,
        state.name,
        state.mode,
        state.activePhase,
        state.lightColor,
        state.pendingTargetPhase,
        JSON.stringify(state.desired_signals),
        JSON.stringify(state.actual_signals),
        state.controllerStatus,
        JSON.stringify(state.queues),
        state.phaseStartedAt,
        JSON.stringify(state.lastGreenAt),
        state.transitionEndsAt,
        state.manualExpiresAt,
        state.timerGeneration,
        state.ackGeneration,
        state.lastSequenceNo,
        state.emergencyDirection,
        state.degradedReason,
        Date.now(),
      );
  }

  private insertAuditRows(entries: AuditEntryDraft[]): void {
    if (entries.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT INTO audit_logs (junction_id, event_type, direction, mode, details_json, timestamp)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const entry of entries) {
      stmt.run(
        entry.junction_id,
        entry.event_type,
        entry.direction,
        entry.mode,
        JSON.stringify(entry.details),
        entry.timestamp,
      );
    }
  }

  private rowToState(row: RawJunctionRow): JunctionState {
    return {
      id: row.id,
      name: row.name,
      mode: row.mode,
      activePhase: row.active_phase,
      lightColor: row.light_color,
      pendingTargetPhase: row.pending_target_phase,
      desired_signals: JSON.parse(row.desired_signals_json) as SignalPair,
      actual_signals: JSON.parse(row.actual_signals_json) as SignalPair,
      controllerStatus: row.controller_status,
      queues: JSON.parse(row.queues_json) as Record<SignalPhase, QueuedVehicle[]>,
      phaseStartedAt: row.phase_started_at,
      lastGreenAt: JSON.parse(row.last_green_at_json) as Record<SignalPhase, number>,
      transitionEndsAt: row.transition_ends_at,
      manualExpiresAt: row.manual_expires_at,
      timerGeneration: row.timer_generation,
      ackGeneration: row.ack_generation,
      lastSequenceNo: row.last_sequence_no,
      emergencyDirection: row.emergency_direction,
      degradedReason: row.degraded_reason,
    };
  }
}

