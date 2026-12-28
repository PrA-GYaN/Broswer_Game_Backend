/**
 * One player's smoothed round-trip time (SRS §7.1, S2-T06), from pings the
 * server sends and the pongs that answer them.
 *
 * Only a pong for a ping still waiting counts, once: unsolicited, repeated and
 * unknown pongs change nothing. A client can still answer late and so inflate
 * its RTT; lag compensation caps the rewind for that reason (rewind.ts).
 */

/** Weight of a new sample in the moving average (the classic TCP value). */
export const RTT_EWMA_WEIGHT = 0.125;
/** Pings that may wait for an answer. Older ones are forgotten, so memory stays bounded. */
export const MAX_PENDING_PINGS = 5;

export class RttTracker {
  /** Send time of each unanswered ping by id, oldest first. */
  readonly #pending = new Map<number, number>();
  #nextId = 0;
  #smoothedMs: number | undefined;

  /** Smoothed RTT in ms, or undefined until the first pong arrives. */
  get smoothedMs(): number | undefined {
    return this.#smoothedMs;
  }

  /** Records a ping sent at `nowMs` (monotonic) and returns its id. */
  ping(nowMs: number): number {
    const id = this.#nextId;
    this.#nextId = (id + 1) >>> 0;
    this.#pending.set(id, nowMs);
    if (this.#pending.size > MAX_PENDING_PINGS) this.#pending.delete(this.#pending.keys().next().value!);
    return id;
  }

  /** Takes the sample for the ping `id`. False if no such ping is waiting. */
  pong(id: number, nowMs: number): boolean {
    const sentAt = this.#pending.get(id);
    if (sentAt === undefined) return false;
    this.#pending.delete(id);
    const sample = nowMs - sentAt;
    this.#smoothedMs = this.#smoothedMs === undefined ? sample : this.#smoothedMs + RTT_EWMA_WEIGHT * (sample - this.#smoothedMs);
    return true;
  }

  /** Forgets everything measured on a connection that is gone. Ids carry on, so an old pong can't match a new ping. */
  reset(): void {
    this.#pending.clear();
    this.#smoothedMs = undefined;
  }
}
