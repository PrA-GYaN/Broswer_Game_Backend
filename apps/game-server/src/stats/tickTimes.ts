/** How long simulation ticks take, in ms of real time, as on NFR-08: what a tick waits for a throttled CPU counts too. */
export interface TickTimeSummary {
  readonly ticks: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

export class TickTimes {
  readonly #ms: number[] = [];

  /** Runs one tick and records how long it took. */
  measure(tick: () => void): void {
    const from = performance.now();
    tick();
    this.add(performance.now() - from);
  }

  add(ms: number): void {
    this.#ms.push(ms);
  }

  summary(): TickTimeSummary {
    const sorted = [...this.#ms].sort((a, b) => a - b);
    // Nearest rank: this share of the ticks took this long or less.
    const rank = (share: number) => round(sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0);
    return { ticks: sorted.length, p50Ms: rank(0.5), p95Ms: rank(0.95), maxMs: rank(1) };
  }
}

const round = (ms: number) => Math.round(ms * 1000) / 1000;
