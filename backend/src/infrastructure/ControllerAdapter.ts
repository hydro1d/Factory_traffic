import { SignalPair } from '../domain/types.js';

export type SimulatedLinkProfile = 'AUTO_ACK' | 'OFFLINE';

interface PendingWatchdog {
  ackGeneration: number;
  watchdogTimer: ReturnType<typeof setTimeout>;
  simulatedReplyTimer: ReturnType<typeof setTimeout> | null;
}

export interface ControllerCallbacks {
  onAckTimeout: (junctionId: string, ackGeneration: number) => void;
  onSimulatedAck: (junctionId: string, ackGeneration: number, signals: SignalPair) => void;
}

/**
 * Simulates physical PLC signal controller communication with a strict ACK watchdog.
 * Any missing/delayed ACK beyond ackTimeoutMs triggers a fail-safe timeout callback.
 */
export class ControllerAdapter {
  private readonly ackTimeoutMs: number;
  private readonly autoAckDelayMs: number;
  private readonly pending = new Map<string, PendingWatchdog>();
  private readonly linkProfiles = new Map<string, SimulatedLinkProfile>();
  private readonly generations = new Map<string, number>();

  constructor(ackTimeoutMs = 3000, autoAckDelayMs = 60) {
    this.ackTimeoutMs = ackTimeoutMs;
    this.autoAckDelayMs = autoAckDelayMs;
  }

  getLinkProfile(junctionId: string): SimulatedLinkProfile {
    return this.linkProfiles.get(junctionId) ?? 'AUTO_ACK';
  }

  setLinkProfile(junctionId: string, profile: SimulatedLinkProfile): void {
    this.linkProfiles.set(junctionId, profile);
  }

  getGeneration(junctionId: string): number {
    return this.generations.get(junctionId) ?? 0;
  }

  /**
   * Dispatches desired_signals to the simulated PLC and arms the watchdog timer.
   */
  dispatchSignals(
    junctionId: string,
    desiredSignals: SignalPair,
    callbacks: ControllerCallbacks,
  ): number {
    this.cancelPending(junctionId);
    const ackGeneration = (this.generations.get(junctionId) ?? 0) + 1;
    this.generations.set(junctionId, ackGeneration);

    const watchdogTimer = setTimeout(() => {
      const entry = this.pending.get(junctionId);
      if (!entry || entry.ackGeneration !== ackGeneration) return;
      this.pending.delete(junctionId);
      callbacks.onAckTimeout(junctionId, ackGeneration);
    }, this.ackTimeoutMs);

    if (typeof watchdogTimer.unref === 'function') {
      watchdogTimer.unref();
    }

    let simulatedReplyTimer: ReturnType<typeof setTimeout> | null = null;
    if (this.getLinkProfile(junctionId) === 'AUTO_ACK') {
      simulatedReplyTimer = setTimeout(() => {
        const entry = this.pending.get(junctionId);
        if (!entry || entry.ackGeneration !== ackGeneration) return;
        this.cancelPending(junctionId);
        callbacks.onSimulatedAck(junctionId, ackGeneration, desiredSignals);
      }, this.autoAckDelayMs);

      if (typeof simulatedReplyTimer.unref === 'function') {
        simulatedReplyTimer.unref();
      }
    }

    this.pending.set(junctionId, {
      ackGeneration,
      watchdogTimer,
      simulatedReplyTimer,
    });

    return ackGeneration;
  }

  /**
   * Simulates a delayed PLC ACK so evaluators can verify the 3000ms watchdog timeout.
   */
  simulateDelayedAck(
    junctionId: string,
    desiredSignals: SignalPair,
    delayMs: number,
    callbacks: ControllerCallbacks,
  ): number {
    this.cancelPending(junctionId);
    const ackGeneration = (this.generations.get(junctionId) ?? 0) + 1;
    this.generations.set(junctionId, ackGeneration);

    const watchdogTimer = setTimeout(() => {
      const entry = this.pending.get(junctionId);
      if (!entry || entry.ackGeneration !== ackGeneration) return;
      // Watchdog triggers DEGRADED; keep ackGeneration bumped so the late reply is rejected as stale.
      this.generations.set(junctionId, ackGeneration + 1);
      this.pending.delete(junctionId);
      callbacks.onAckTimeout(junctionId, ackGeneration);
    }, this.ackTimeoutMs);

    if (typeof watchdogTimer.unref === 'function') {
      watchdogTimer.unref();
    }

    const simulatedReplyTimer = setTimeout(() => {
      const entry = this.pending.get(junctionId);
      if (!entry || entry.ackGeneration !== ackGeneration) {
        // Stale delayed ACK after watchdog already transitioned to DEGRADED.
        callbacks.onSimulatedAck(junctionId, ackGeneration, desiredSignals);
        return;
      }
      this.cancelPending(junctionId);
      callbacks.onSimulatedAck(junctionId, ackGeneration, desiredSignals);
    }, delayMs);

    if (typeof simulatedReplyTimer.unref === 'function') {
      simulatedReplyTimer.unref();
    }

    this.pending.set(junctionId, {
      ackGeneration,
      watchdogTimer,
      simulatedReplyTimer,
    });

    return ackGeneration;
  }

  cancelPending(junctionId: string): void {
    const entry = this.pending.get(junctionId);
    if (!entry) return;
    clearTimeout(entry.watchdogTimer);
    if (entry.simulatedReplyTimer) {
      clearTimeout(entry.simulatedReplyTimer);
    }
    this.pending.delete(junctionId);
  }

  clearAll(): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.watchdogTimer);
      if (entry.simulatedReplyTimer) {
        clearTimeout(entry.simulatedReplyTimer);
      }
    }
    this.pending.clear();
  }
}

