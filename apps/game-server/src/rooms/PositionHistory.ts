/**
 * Where every player was during the last 12 ticks (SRS §7.6, S3-T05), for lag
 * compensation. A ring buffer: recording a tick forgets the oldest one, so
 * memory is bounded and players who left are gone after 12 ticks.
 */
import type { Hitbox } from "@pragyan0000/arena-game-core";

/** 400 ms at 30 Hz: more than the longest rewind (MAX_REWIND_MS). */
export const HISTORY_TICKS = 12;

interface Recorded {
  readonly tick: number;
  readonly hitboxes: readonly Hitbox[];
}

export class PositionHistory {
  /** Oldest first. */
  readonly #ticks: Recorded[] = [];

  get size(): number {
    return this.#ticks.length;
  }

  /** Call once per tick, with increasing ticks. */
  record(tick: number, hitboxes: readonly Hitbox[]): void {
    this.#ticks.push({ tick, hitboxes });
    if (this.#ticks.length > HISTORY_TICKS) this.#ticks.shift();
  }

  /**
   * The hitboxes at the end of `tick`. A tick from before the first record gives
   * the oldest one (R85-02). Empty only if nothing has been recorded yet.
   */
  at(tick: number): readonly Hitbox[] {
    const recorded = this.#ticks.findLast((r) => r.tick <= tick) ?? this.#ticks[0];
    return recorded?.hitboxes ?? [];
  }
}
