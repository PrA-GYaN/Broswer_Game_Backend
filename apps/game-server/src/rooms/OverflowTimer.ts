/**
 * Decides when a player's input queue has overflowed "continuously" for too
 * long (SRS §7.2, S2-T03). Measured in server ticks, so it is deterministic.
 *
 * An overflow episode starts with a dropped input and ends once `gapTicks`
 * pass without another. The gap absorbs network jitter: a flood can easily
 * leave a tick or two without a drop (R85-04).
 */
export class OverflowTimer {
  #tick = 0;
  #startedAt = 0;
  #lastDropAt = -Infinity;

  constructor(
    readonly limitTicks: number,
    readonly gapTicks: number,
  ) {}

  /** Call once per tick. True when the current episode has lasted longer than the limit. */
  update(droppedThisTick: boolean): boolean {
    this.#tick++;
    if (!droppedThisTick) return false;
    if (this.#tick - this.#lastDropAt > this.gapTicks) this.#startedAt = this.#tick;
    this.#lastDropAt = this.#tick;
    return this.#tick - this.#startedAt > this.limitTicks;
  }

  reset(): void {
    this.#lastDropAt = -Infinity;
  }
}
