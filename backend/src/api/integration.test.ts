import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { AppRuntime, createApp } from '../server.js';

class MemorySocket extends Duplex {
  override _read(): void {}
  override _write(
    _chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    callback();
  }
}

async function invokeApp(
  runtime: AppRuntime,
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const socket = new MemorySocket();
  const req = new http.IncomingMessage(socket as never);
  req.method = method;
  req.url = `/api${urlPath}`;

  const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
  if (payload) {
    req.headers['content-type'] = 'application/json';
    req.headers['content-length'] = String(payload.length);
  }

  const res = new http.ServerResponse(req);
  const chunks: Buffer[] = [];
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  return new Promise((resolve, reject) => {
    res.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return (origWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof res.write;

    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      const result = (origEnd as (...a: unknown[]) => http.ServerResponse)(chunk, ...rest);
      const raw = Buffer.concat(chunks).toString('utf8');
      const headerEnd = raw.indexOf('\r\n\r\n');
      const bodyStr = headerEnd !== -1 ? raw.slice(headerEnd + 4) : raw;
      try {
        resolve({
          status: res.statusCode,
          data: bodyStr ? (JSON.parse(bodyStr) as Record<string, unknown>) : {},
        });
      } catch (err) {
        reject(err);
      }
      return result;
    }) as typeof res.end;

    res.on('error', reject);
    runtime.app(req, res);

    if (payload) req.push(payload);
    req.push(null);
  });
}

async function startTestRuntime(options: Parameters<typeof createApp>[0] = {}): Promise<{
  runtime: AppRuntime;
  dbPath: string;
  close: () => Promise<void>;
}> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-traffic-test-'));
  const dbPath = options.dbPath ?? path.join(tmpDir, 'test.db');
  const runtime = await createApp({
    dbPath,
    engineConfig: {
      yellowDurationMs: 120,
      allRedDurationMs: 80,
      manualTtlMs: 500,
      minGreenMs: 50,
      starvationThresholdSec: 45,
      ...options.engineConfig,
    },
    ackTimeoutMs: options.ackTimeoutMs ?? 200,
    autoAckDelayMs: options.autoAckDelayMs ?? 15,
    schedulerIntervalMs: options.schedulerIntervalMs ?? 5000,
  });

  return {
    runtime,
    dbPath,
    close: async () => {
      runtime.service.stop();
      runtime.db.close();
    },
  };
}

describe('Factory Traffic REST API & SQLite Integration', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it('seeds JUNCTION_A, allows dynamic JUNCTION_B creation, and rejects raw light commands', async () => {
    const srv = await startTestRuntime();
    cleanups.push(srv.close);

    const listRes = await invokeApp(srv.runtime, 'GET', '/junctions');
    expect(listRes.status).toBe(200);
    const junctions = listRes.data.junctions as Array<{ id: string }>;
    expect(junctions.map((j) => j.id)).toEqual(['JUNCTION_A']);

    const createRes = await invokeApp(srv.runtime, 'POST', '/junctions', {
      id: 'JUNCTION_B',
      name: 'Bay B Loading Dock',
    });
    expect(createRes.status).toBe(201);

    // Rejects raw light color manipulation.
    const badCmd = await invokeApp(srv.runtime, 'POST', '/junctions/JUNCTION_A/commands', {
      command: 'SET_LIGHT',
      light: 'GREEN',
    });
    expect(badCmd.status).toBe(400);
  });

  it('enforces idempotency, out-of-order sequence logging, and concurrent Promise.all safety', async () => {
    const srv = await startTestRuntime();
    cleanups.push(srv.close);

    // Seed event e-dup first so the concurrent batch contains a true duplicate.
    await invokeApp(srv.runtime, 'POST', '/telemetry/events', {
      event_id: 'e-dup',
      junction_id: 'JUNCTION_A',
      event_type: 'VEHICLE_ARRIVED',
      direction: 'NORTH_SOUTH',
      vehicle_id: 'fork-0',
      vehicle_type: 'FORKLIFT',
      sequence_no: 5,
      timestamp: Date.now(),
    });

    const results = await Promise.all([
      invokeApp(srv.runtime, 'POST', '/telemetry/events', {
        event_id: 'e-1',
        junction_id: 'JUNCTION_A',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH_SOUTH',
        vehicle_id: 'fork-1',
        vehicle_type: 'FORKLIFT',
        sequence_no: 6,
        timestamp: Date.now(),
      }),
      invokeApp(srv.runtime, 'POST', '/telemetry/events', {
        event_id: 'e-2',
        junction_id: 'JUNCTION_A',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'EAST_WEST',
        vehicle_id: 'trk-1',
        vehicle_type: 'TRUCK',
        sequence_no: 3, // Out-of-order
        timestamp: Date.now(),
      }),
      invokeApp(srv.runtime, 'POST', '/telemetry/events', {
        event_id: 'e-3',
        junction_id: 'JUNCTION_A',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'EAST_WEST',
        vehicle_id: 'amb-1',
        vehicle_type: 'EMERGENCY',
        sequence_no: 7,
        timestamp: Date.now(),
      }),
      invokeApp(srv.runtime, 'POST', '/junctions/JUNCTION_A/commands', {
        command: 'MANUAL_GREEN_REQUEST',
        direction: 'NORTH_SOUTH',
      }),
      invokeApp(srv.runtime, 'POST', '/telemetry/events', {
        event_id: 'e-dup',
        junction_id: 'JUNCTION_A',
        event_type: 'VEHICLE_ARRIVED',
        direction: 'NORTH_SOUTH',
        vehicle_id: 'fork-0',
        vehicle_type: 'FORKLIFT',
        sequence_no: 5,
        timestamp: Date.now(),
      }),
    ]);

    expect(results[4].data).toMatchObject({ status: 'DUPLICATE_IGNORED', event_id: 'e-dup' });

    // Wait for clearance sequence (120ms + 80ms) to complete.
    await new Promise((r) => setTimeout(r, 260));

    const jRes = await invokeApp(srv.runtime, 'GET', '/junctions/JUNCTION_A');
    const junction = jRes.data.junction as {
      mode: string;
      activePhase: string;
      lightColor: string;
      desired_signals: { NORTH_SOUTH: string; EAST_WEST: string };
    };

    expect(junction.mode).toBe('EMERGENCY');
    expect(junction.activePhase).toBe('EAST_WEST');
    expect(junction.lightColor).toBe('GREEN');
    expect(junction.desired_signals).toEqual({ NORTH_SOUTH: 'RED', EAST_WEST: 'GREEN' });

    const histRes = await invokeApp(
      srv.runtime,
      'GET',
      '/junctions/JUNCTION_A/history?event_type=SEQUENCE_OUT_OF_ORDER',
    );
    const history = histRes.data.history as Array<{ event_type: string }>;
    expect(history.length).toBeGreaterThanOrEqual(1);
  });

  it('forces DEGRADED ALL_RED on DELAYED_ACK timeout and recovers on valid ACK', async () => {
    const srv = await startTestRuntime({ ackTimeoutMs: 150, autoAckDelayMs: 10 });
    cleanups.push(srv.close);

    const delayRes = await invokeApp(srv.runtime, 'POST', '/controller/ack', {
      junction_id: 'JUNCTION_A',
      status: 'DELAYED_ACK',
      delay_ms: 320,
    });
    expect(delayRes.status).toBe(200);

    // Wait past 150ms watchdog timeout.
    await new Promise((r) => setTimeout(r, 210));
    const degradedRes = await invokeApp(srv.runtime, 'GET', '/junctions/JUNCTION_A');
    const degraded = degradedRes.data.junction as {
      mode: string;
      lightColor: string;
      controllerStatus: string;
    };
    expect(degraded.mode).toBe('DEGRADED');
    expect(degraded.lightColor).toBe('ALL_RED');
    expect(degraded.controllerStatus).toBe('TIMEOUT');

    // Wait for late ACK (320ms) and verify it does NOT corrupt DEGRADED state.
    await new Promise((r) => setTimeout(r, 150));
    const stillDegradedRes = await invokeApp(srv.runtime, 'GET', '/junctions/JUNCTION_A');
    const stillDegraded = stillDegradedRes.data.junction as { mode: string };
    expect(stillDegraded.mode).toBe('DEGRADED');

    // Send valid ACK matching ALL_RED to recover.
    const ackRes = await invokeApp(srv.runtime, 'POST', '/controller/ack', {
      junction_id: 'JUNCTION_A',
      status: 'ACK',
      actual_signals: { NORTH_SOUTH: 'RED', EAST_WEST: 'RED' },
    });
    expect(ackRes.status).toBe(200);
    const recovered = ackRes.data.junction as { mode: string; controllerStatus: string };
    expect(recovered.mode).toBe('AUTOMATIC');
    expect(recovered.controllerStatus).toBe('ONLINE');
  });

  it('recovers mid-transition crash on startup hydration into DEGRADED ALL_RED with SYSTEM_RECOVERY', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-crash-test-'));
    const dbPath = path.join(tmpDir, 'crash.db');

    const firstBoot = await startTestRuntime({
      dbPath,
      engineConfig: { yellowDurationMs: 5000, allRedDurationMs: 2000 },
    });

    await invokeApp(firstBoot.runtime, 'POST', '/junctions/JUNCTION_A/commands', {
      command: 'MANUAL_GREEN_REQUEST',
      direction: 'EAST_WEST',
    });
    await firstBoot.close();

    const secondBoot = await startTestRuntime({ dbPath });
    cleanups.push(secondBoot.close);

    const res = await invokeApp(secondBoot.runtime, 'GET', '/junctions/JUNCTION_A');
    const junction = res.data.junction as {
      mode: string;
      lightColor: string;
      desired_signals: { NORTH_SOUTH: string; EAST_WEST: string };
    };
    expect(junction.mode).toBe('DEGRADED');
    expect(junction.lightColor).toBe('ALL_RED');
    expect(junction.desired_signals).toEqual({ NORTH_SOUTH: 'RED', EAST_WEST: 'RED' });

    const histRes = await invokeApp(
      secondBoot.runtime,
      'GET',
      '/junctions/JUNCTION_A/history?event_type=SYSTEM_RECOVERY',
    );
    const history = histRes.data.history as Array<{ event_type: string }>;
    expect(history.length).toBeGreaterThanOrEqual(1);
  });

  it('verifies conflicting axis blocking, duplicate event queue stability, underflow clamping, and OFFLINE/NACK fail-safe', async () => {
    const srv = await startTestRuntime();
    cleanups.push(srv.close);

    // 1. Conflicting GREEN requests: first starts YELLOW clearance, second conflicting axis returns 409.
    const firstManual = await invokeApp(srv.runtime, 'POST', '/junctions/JUNCTION_A/commands', {
      command: 'MANUAL_GREEN_REQUEST',
      direction: 'EAST_WEST',
    });
    expect(firstManual.status).toBe(200);

    const conflictingManual = await invokeApp(srv.runtime, 'POST', '/junctions/JUNCTION_A/commands', {
      command: 'MANUAL_GREEN_REQUEST',
      direction: 'NORTH_SOUTH',
    });
    expect(conflictingManual.status).toBe(409);

    // Wait for clearance to finish and return to AUTOMATIC.
    await new Promise((r) => setTimeout(r, 250));
    await invokeApp(srv.runtime, 'POST', '/junctions/JUNCTION_A/commands', {
      command: 'RETURN_TO_AUTOMATIC',
    });

    // 2. Duplicate event_id does not increment queue twice.
    const arrivalPayload = {
      event_id: 'dup-check-1',
      junction_id: 'JUNCTION_A',
      event_type: 'VEHICLE_ARRIVED',
      direction: 'NORTH_SOUTH',
      vehicle_id: 'veh-dup-1',
      vehicle_type: 'FORKLIFT',
      sequence_no: 1,
      timestamp: Date.now(),
    };
    const arr1 = await invokeApp(srv.runtime, 'POST', '/telemetry/events', arrivalPayload);
    const arr2 = await invokeApp(srv.runtime, 'POST', '/telemetry/events', arrivalPayload);
    expect(arr1.data.status).toBe('PROCESSED');
    expect(arr2.data.status).toBe('DUPLICATE_IGNORED');

    const afterDup = await invokeApp(srv.runtime, 'GET', '/junctions/JUNCTION_A');
    const nsQueue = (afterDup.data.junction as { queues: { NORTH_SOUTH: unknown[] } }).queues
      .NORTH_SOUTH;
    expect(nsQueue).toHaveLength(1);

    // 3. VEHICLE_CLEARED when queue is 0 keeps queue at 0.
    const clearEmpty = await invokeApp(srv.runtime, 'POST', '/telemetry/events', {
      event_id: 'clear-empty-ew',
      junction_id: 'JUNCTION_A',
      event_type: 'VEHICLE_CLEARED',
      direction: 'EAST_WEST',
      vehicle_id: 'ghost-ew',
      vehicle_type: 'TRUCK',
      sequence_no: 2,
      timestamp: Date.now(),
    });
    expect(clearEmpty.status).toBe(200);
    expect(clearEmpty.data.warnings).toContain('QUEUE_UNDERFLOW_CLAMPED');
    const ewQueue = (
      clearEmpty.data.junction as { queues: { EAST_WEST: unknown[] } }
    ).queues.EAST_WEST;
    expect(ewQueue).toHaveLength(0);

    // 4. Controller OFFLINE and NACK both force DEGRADED ALL_RED.
    const offlineRes = await invokeApp(srv.runtime, 'POST', '/controller/ack', {
      junction_id: 'JUNCTION_A',
      status: 'OFFLINE',
    });
    expect(offlineRes.status).toBe(200);
    expect(offlineRes.data.junction).toMatchObject({
      mode: 'DEGRADED',
      lightColor: 'ALL_RED',
      controllerStatus: 'OFFLINE',
      desired_signals: { NORTH_SOUTH: 'RED', EAST_WEST: 'RED' },
    });

    // Recover via ACK, then verify NACK also forces DEGRADED ALL_RED.
    await invokeApp(srv.runtime, 'POST', '/controller/ack', {
      junction_id: 'JUNCTION_A',
      status: 'ACK',
      actual_signals: { NORTH_SOUTH: 'RED', EAST_WEST: 'RED' },
    });
    const nackRes = await invokeApp(srv.runtime, 'POST', '/controller/ack', {
      junction_id: 'JUNCTION_A',
      status: 'NACK',
    });
    expect(nackRes.status).toBe(200);
    expect(nackRes.data.junction).toMatchObject({
      mode: 'DEGRADED',
      lightColor: 'ALL_RED',
      controllerStatus: 'NACK',
      desired_signals: { NORTH_SOUTH: 'RED', EAST_WEST: 'RED' },
    });
  });
});
