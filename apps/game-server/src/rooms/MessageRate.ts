/**
 * Per-connection message rate limit (SRS §7.8, S2-T08): at most `limit`
 * messages in any one second. It remembers when the last `limit` messages
 * arrived; a new one is over the limit if the oldest of those is less than a
 * second old.
 *
 * Counting in fixed one-second windows would let almost twice the limit
 * through in a burst across the end of a window. Colyseus' own
 * maxMessagesPerSecond counts that way, and also acts one message late.
 */
export class MessageRate {
  /** Ring buffer of accepted arrival times; `#oldest` is the next slot to overwrite. */
  readonly #arrivals: Float64Array;
  #oldest = 0;

  constructor(limit: number) {
    this.#arrivals = new Float64Array(limit).fill(-Infinity);
  }

  /** Records a message received at `nowMs` (monotonic). False if it is over the limit. */
  accept(nowMs: number): boolean {
    if (nowMs - this.#arrivals[this.#oldest]! < 1000) return false;
    this.#arrivals[this.#oldest] = nowMs;
    this.#oldest = (this.#oldest + 1) % this.#arrivals.length;
    return true;
  }
}
