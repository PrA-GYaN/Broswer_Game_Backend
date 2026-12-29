/**
 * One player's queue of validated inputs (SRS §7.2).
 *
 * A client may send inputs faster than the server applies them. The extras
 * wait here and the room takes them in seq order as the player's credits allow
 * (InputCredits), so each input moves the player by exactly one tick. Inputs
 * whose seq is not newer than the last one queued (duplicates, replays) and
 * inputs beyond `limit` are dropped and counted.
 */
/** An input of any mode. */
export interface Sequenced {
  readonly seq: number;
}

export type PushResult = "queued" | "stale" | "full";

export class InputQueue<Input extends Sequenced> {
  #items: Input[] = [];
  #lastSeq = -1;
  #lastTakenSeq = -1;
  readonly dropped = { stale: 0, full: 0 };

  constructor(readonly limit: number) {}

  get size(): number {
    return this.#items.length;
  }

  push(input: Input): PushResult {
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
  next(): Input | undefined {
    const input = this.#items.shift();
    if (input) this.#lastTakenSeq = input.seq;
    return input;
  }

  /**
   * Empties the queue when its player disconnects. The discarded inputs were
   * never applied, so their seqs become valid again: the returning client
   * continues from any seq above the last one applied (lastProcessedSeq).
   */
  discard(): void {
    this.#items = [];
    this.#lastSeq = this.#lastTakenSeq;
  }
}
