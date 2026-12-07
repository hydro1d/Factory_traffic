# Factory Floor Traffic & Bay Interlock System

A fault-tolerant, event-driven industrial bay intersection controller and SCADA operator console built with Node.js, TypeScript, Express, SQLite (`better-sqlite3`), Zod, React, Vite, and Tailwind CSS.

- **Live Deployment (Render):** https://factory-traffic-interlock-rjs5.onrender.com/
- **API Collection (Postman):** https://www.postman.com/sourabh31-swe-2425161/sourabh-barua-ananyo-s-workspace/collection/7rkv51f/factory-floor-traffic-bay-interlock-api

## Quick Start

### Option A: Single-Command Boot (Root)
```bash
npm run install:all
npm test        # Runs domain invariant unit tests + REST/SQLite integration tests
npm run dev     # Starts Backend (:4000) and Frontend Console (:5173) concurrently
```

### Option B: Separate Terminals
```bash
# Terminal 1 — Backend (http://localhost:4000)
cd backend
npm install
npm test
npm run dev

# Terminal 2 — Operator Console (http://localhost:5173, proxies /api -> :4000)
cd frontend
npm install
npm run dev
```

---

## 1. Architecture & Concurrency Strategy

The backend strictly enforces **Hexagonal / Clean Domain Separation**:

- **`backend/src/domain/` (`types.ts`, `scheduler.ts`, `JunctionEngine.ts`):** Pure TypeScript state machine and deterministic scoring logic with **zero Express, HTTP, or SQLite imports**. All 4 Hard Safety Invariants live here and are verified directly via unit tests without HTTP or database mocks.
- **`backend/src/infrastructure/` (`db.ts`, `JunctionLock.ts`, `ControllerAdapter.ts`, `JunctionService.ts`):**
  - **Per-Junction Async Mutex (`JunctionLock`):** Maintains a tail-promise queue keyed by `junctionId`. Concurrent HTTP requests, background clearance timers, and PLC watchdog callbacks targeting the *same* junction execute strictly sequentially in arrival order, while independent junctions (`JUNCTION_A`, `JUNCTION_B`, etc.) run without blocking each other.
  - **Atomic SQLite Persistence (`TrafficDatabase`):** Uses WAL-mode `better-sqlite3` transactions (`commitTransition`) so junction state, idempotency keys (`processed_events`), and immutable history (`audit_logs`) commit together atomically.
  - **PLC Watchdog (`ControllerAdapter`):** Tracks `desired_signals` vs. `actual_signals` with a `3000ms` ACK watchdog and generation tokens (`ackGeneration`). Any `NACK`, `OFFLINE`, signal divergence, or missed ACK latches the junction into `DEGRADED` (`ALL_RED`) and disables auto-ACK until an explicit `ACK` recovers the link.
- **`backend/src/api/routes.ts`:** Thin REST transport using strict Zod schemas (`.strict()` rejects raw light color writes with `400 Bad Request`).

---

## 2. Scheduling & State Machine

### Deterministic Phase Scoring Formula
In `AUTOMATIC` mode, each corridor (`NORTH_SOUTH`, `EAST_WEST`) is scored deterministically (`backend/src/domain/scheduler.ts`):

```text
Score(phase) = QueueSize
             + Sum(VehiclePriorityWeights)
             + (WaitSeconds * 2)
             + StarvationBoost
```

- **Vehicle Priority Weights:** `EMERGENCY = 1000`, `TRUCK = 30`, `FORKLIFT = 20`, `EMPLOYEE_VEHICLE = 10`.
- **Wait Time:** Seconds elapsed since `max(lastGreenAt[phase], oldestQueuedVehicle.arrived_at)` while the phase is not `GREEN`.
- **Starvation Protection:** If `WaitSeconds > 45s`, adds `+200` (`STARVATION_BOOST`), overriding `minGreenMs` dwell so low-priority vehicles cannot starve behind continuous truck traffic.

### Mandatory Clearance State Machine
Direct `GREEN -> GREEN` transitions are forbidden (`DomainInvariantError`). Every phase change steps through non-blocking `setTimeout` phases guarded by `timerGeneration` tokens:

```mermaid
stateDiagram-v2
    [*] --> GREEN_NS
    GREEN_NS --> YELLOW_NS: Phase Switch / Manual / Emergency
    YELLOW_NS --> ALL_RED: 5000ms Timer (gen matches)
    ALL_RED --> GREEN_EW: 2000ms Timer (gen matches)
    GREEN_EW --> YELLOW_EW: Phase Switch / Manual / Emergency
    YELLOW_EW --> ALL_RED_2: 5000ms Timer (gen matches)
    ALL_RED_2 --> GREEN_NS: 2000ms Timer (gen matches)

    GREEN_NS --> DEGRADED_ALL_RED: NACK / OFFLINE / Divergence / ACK Timeout (3s)
    YELLOW_NS --> DEGRADED_ALL_RED: NACK / OFFLINE / Divergence / ACK Timeout (3s)
    ALL_RED --> DEGRADED_ALL_RED: NACK / OFFLINE / Divergence / ACK Timeout (3s)
    DEGRADED_ALL_RED --> ALL_RED_RECOVERY: Valid Controller ACK (ONLINE)
```

### Arbitration Rules
1. `DEGRADED` (`ALL_RED` fail-safe) overrides everything until PLC sends a valid `ACK` matching `ALL_RED`.
2. `EMERGENCY` preempts both `AUTOMATIC` and `MANUAL` modes immediately (redirecting mid-flight clearance targets safely without skipping `YELLOW -> ALL_RED`).
3. Conflicting `MANUAL_GREEN_REQUEST` commands during `YELLOW`/`ALL_RED` clearance or active `EMERGENCY` are rejected with `409 Conflict`.
4. `MANUAL` overrides automatically expire after `60s` of inactivity back to `AUTOMATIC`.

---

## 3. Crash Recovery Protocol

All junction state—including `lightColor`, `pendingTargetPhase`, `desired_signals`, `actual_signals`, `queues`, `manualExpiresAt`, and `timerGeneration`—is persisted synchronously inside SQLite transactions on every transition.

On startup (`JunctionService.bootstrap()`):
1. All persisted junctions are loaded from SQLite and passed through `JunctionEngine.recoverOnStartup()`.
2. **Mid-Transition Crash (`YELLOW` or `ALL_RED`):** Because in-memory `setTimeout` handles are lost on process crash and remaining clearance duration cannot be trusted across downtime, the engine **immediately drops to `DEGRADED` (`ALL_RED`)**, clears `pendingTargetPhase`, increments `timerGeneration`, and writes an immutable `SYSTEM_RECOVERY` audit entry.
3. **Manual Override Crash:** If `manualExpiresAt` has already passed during downtime, the junction reverts to `AUTOMATIC`; otherwise the remaining TTL timer is rescheduled.
4. **Steady-State (`GREEN`):** Resumes cleanly with a `HYDRATED_STEADY_STATE` `SYSTEM_RECOVERY` log.

---

## 4. Assumptions / Questions / Requirement Issues

- **Out-of-order `VEHICLE_CLEARED` / Missing `vehicle_id`:** Sensors can emit `VEHICLE_CLEARED` before `VEHICLE_ARRIVED` or without matching a tracked ID. Rather than rejecting with `404` or letting counts go negative, `JunctionEngine` removes the exact `vehicle_id` if present, falls back to the oldest vehicle of matching `vehicle_type` if the queue is non-empty, and clamps empty queues at `0` (`QUEUE_UNDERFLOW_CLAMPED` warning).
- **Out-of-order `sequence_no`:** Rather than dropping stale-sequence telemetry (which could lose valid vehicle arrivals from lagging sensors), the engine logs a `SEQUENCE_OUT_OF_ORDER` audit warning and still processes unique `event_id` records safely.
- **Timer Drift & `setTimeout`:** JavaScript `setTimeout` is subject to event-loop jitter (typically a few milliseconds). Safety is preserved because transitions are gated on `timerGeneration` tokens and wall-clock `Date.now()` checks, never assuming exact tick intervals.
- **Single-Node Mutex vs. Horizontal Scaling:** `JunctionLock` is an in-process Promise queue suitable for a single Node.js controller instance paired with embedded SQLite. Scaling to active-active multi-node deployments would require replacing `JunctionLock` with distributed leases (e.g., Redis Redlock or PostgreSQL advisory locks) and centralizing timer ownership.
- **PLC Auto-ACK Simulation Default:** Healthy simulated junctions default to an `AUTO_ACK` profile (`60ms` latency) so evaluators can observe `AUTOMATIC` and `MANUAL` transitions normally, while `NACK`, `OFFLINE`, and `DELAYED_ACK` (`4500ms > 3000ms` watchdog) deterministically latch `DEGRADED` until an explicit `ACK` is dispatched.

---

## 5. Implementation Status & Next Steps

### Completed
- [x] Pure TypeScript domain state machine (`JunctionEngine`, `scheduler`, `types`) zero-coupled from HTTP/DB
- [x] All 4 Hard Safety Invariants enforced and proven via Vitest unit tests
- [x] Per-junction async Promise mutex (`JunctionLock`) + WAL SQLite atomic persistence (`db.ts`)
- [x] PLC controller watchdog (`ControllerAdapter`, `3000ms` timeout) & `DEGRADED` fail-safe latch
- [x] Full REST API (`telemetry/events`, `junctions`, `commands`, `controller/ack`, `history`) + Zod validation
- [x] Crash recovery hydration (`SYSTEM_RECOVERY`) verified via integration tests
- [x] Industrial SCADA Operator Console (4-way schematic, live 1s polling, 1-click 5-request `Promise.all` stress test, filterable audit table, dynamic junction creator)
- [x] Postman/Thunder Client collection (`api-collection.json`)

### Next Steps (Production Hardening)
- [ ] Replace 1s HTTP polling with Server-Sent Events (SSE) or WebSocket push for sub-100ms UI updates
- [ ] Integrate real industrial fieldbus/MQTT broker adapter (e.g. Mosquitto / OPC-UA) behind `ControllerAdapter`
- [ ] Add operator authentication & RBAC audit attribution (`operator_id` from JWT/OIDC)
- [ ] Add Prometheus metrics (`/metrics`) for clearance latency, watchdog timeouts, and queue depths

---

## 6. AI/Tool Usage

AI assistance was used transparently as an engineering productivity multiplier while human engineering judgment governed safety boundaries and concurrency design:

- **AI Assistant:** [Google Antigravity](https://antigravity.google/) (powered by Gemini)
- **API Testing & Collection:** [Postman](https://www.postman.com/) — [Factory Floor Traffic & Bay Interlock Collection](https://www.postman.com/sourabh31-swe-2425161/sourabh-barua-ananyo-s-workspace/collection/7rkv51f/factory-floor-traffic-bay-interlock-api)
- **Cloud Hosting:** [Render](https://render.com/) via [render.yaml](render.yaml)
- **Human-Governed Architecture:** Domain/infrastructure separation, per-junction Promise-queue locking strategy, timer generation token invalidation, `DEGRADED` auto-ACK latch behavior, and crash-recovery semantics (`YELLOW`/`ALL_RED` fallback to `ALL_RED`) were explicitly specified and verified.
- **AI-Assisted Execution:** Used to scaffold TypeScript boilerplate, Zod validation schemas, Tailwind SCADA layout components, Vitest unit/integration test suites, and `api-collection.json` / `README.md` formatting, with every test assertion and edge case reviewed and executed against real SQLite transactions.

