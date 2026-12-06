/**
 * Per-junction async Promise-queue mutex.
 * Events on the same junction execute strictly sequentially in arrival order,
 * while different junctions run concurrently without blocking each other.
 */
export class JunctionLock {
  private readonly tails = new Map<string, Promise<void>>();

  async withJunctionLock<T>(junctionId: string, fn: () => Promise<T> | T): Promise<T> {
    const previousTail = this.tails.get(junctionId) ?? Promise.resolve();

    let release!: () => void;
    const currentTail = new Promise<void>((resolve) => {
      release = resolve;
    });

    const queuedTail = previousTail.then(
      () => currentTail,
      () => currentTail,
    );
    this.tails.set(junctionId, queuedTail);

    await previousTail.catch(() => {
      // Previous holder failed; this caller still proceeds safely.
    });

    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(junctionId) === queuedTail) {
        this.tails.delete(junctionId);
      }
    }
  }
}

