/**
 * One player's input credits (SRS §7.2, S2-T01, ADR-005).
 *
 * A player earns 1 credit per server tick and each applied input costs 1, so
 * over N ticks at most N + `bankLimit` inputs are ever applied, however many
 * the client sends. The bank lets a player catch up after a short stall.
 *
 * The limit applies to what is carried over from one tick to the next
 * (`settle`), not to the credit just earned. Otherwise a player with a full
 * bank would lose the credit of the very tick they start catching up in, and
 * would stay one input behind after a 200 ms stall.
 */
export class InputCredits {
  #banked = 0;

  constructor(readonly bankLimit: number) {}

  get banked(): number {
    return this.#banked;
  }

  /** The credit for one server tick, at its start. */
  earn(): void {
    this.#banked++;
  }

  /** Takes one credit. False if there is none. */
  spend(): boolean {
    if (this.#banked === 0) return false;
    this.#banked--;
    return true;
  }

  /** At the end of a tick: keeps at most `bankLimit` credits for later. */
  settle(): void {
    this.#banked = Math.min(this.bankLimit, this.#banked);
  }

  reset(): void {
    this.#banked = 0;
  }
}
