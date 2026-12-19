/**
 * One player's queue of validated inputs (SRS §7.2, R85-05).
 *
 * A client may send inputs faster than the server ticks. The extras wait here
 * and the room applies one per tick, in seq order, so each input moves the
 * player by exactly one tick. Inputs whose seq is not newer than the last one
 * queued (duplicates, replays) and inputs beyond `limit` are dropped and
 * counted. The input credit budget (S2) builds on this queue.
 */
import type { InputMsg } from "@pragyan0000/arena-protocol";

export type PushResult = "queued" | "stale" | "full";

export class InputQueue {
  readonly #items: InputMsg[] = [];
  #lastSeq = -1;
  readonly dropped = { stale: 0, full: 0 };

  constructor(readonly limit: number) {}

  get size(): number {
    return this.#items.length;
  }

  push(input: InputMsg): PushResult {
    if (input.seq <= this.#lastSeq) {
      this.dropped.stale++;
      return "stale";
    }
    if (this.#items.length >= this.limit) {
      this.dropped.full++;
      return "full";
    }
    this.#lastSeq = input.seq;
    this.#items.push(input);
    return "queued";
  }

  /** The oldest queued input, removed from the queue. */
  next(): InputMsg | undefined {
    return this.#items.shift();
  }
}
