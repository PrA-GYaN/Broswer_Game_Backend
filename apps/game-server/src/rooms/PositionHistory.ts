/**
 * Where every player was during the last 12 ticks (SRS §7.6, S3-T05), for lag
 * compensation; in 3D also how the doors were (LAG-07). A ring buffer: recording a tick forgets the oldest one, so
 * memory is bounded and players who left are gone after 12 ticks.
 */
/** 400 ms at 30 Hz: more than the longest rewind (MAX_REWIND_MS). */
export const HISTORY_TICKS = 12;

/** `Seen` is what is kept of each tick. It must not change afterwards. */
export class PositionHistory<Seen> {
  /** Oldest first. */
  readonly #ticks: Array<{ readonly tick: number; readonly seen: Seen }> = [];

  get size(): number {
    return this.#ticks.length;
  }

  /** Call once per tick, with increasing ticks. */
  record(tick: number, seen: Seen): void {
    this.#ticks.push({ tick, seen });
    if (this.#ticks.length > HISTORY_TICKS) this.#ticks.shift();
  }

  /**
   * What was recorded at the end of `tick`. A tick from before the first record gives
   * the oldest one (R85-02). Undefined only if nothing has been recorded yet.
   */
  at(tick: number): Seen | undefined {
    return (this.#ticks.findLast((r) => r.tick <= tick) ?? this.#ticks[0])?.seen;
  }
}
