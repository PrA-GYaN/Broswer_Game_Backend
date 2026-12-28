/**
 * The phases of a match room and when they change (SRS §8.1, S4-T07 to S4-T10).
 * Counted in server ticks, so tests can run through it by hand.
 *
 *   waiting → filling → countdown → playing → ended → disposed
 *
 * It only decides. ArenaMatchRoom asks it once per tick and does the rest:
 * locking the room, starting the match, disconnecting everyone.
 */
import { MATCH_TICKS, TICK_RATE } from "@pragyan0000/arena-game-core";
import type { MatchPhase } from "@pragyan0000/arena-protocol";

/** A match needs at least this many players. */
export const MIN_PLAYERS = 2;

export interface PhaseTicks {
  /** From the first join, at most: 10 s. */
  readonly waiting: number;
  /** 5 s. */
  readonly countdown: number;
  /** How long the results stay up: 10 s. */
  readonly ended: number;
}
export const PHASE_TICKS: PhaseTicks = { waiting: 10 * TICK_RATE, countdown: 5 * TICK_RATE, ended: 10 * TICK_RATE };

export interface Attendance {
  /** Players with a slot, including slots held for a player who lost their connection. */
  readonly slots: number;
  /** Players with a connection. */
  readonly connected: number;
  readonly capacity: number;
}

export class MatchLifecycle {
  #phase: MatchPhase = "waiting";
  #endsAt = 0;
  /** Set by the first join, and kept if the countdown is called off. 0: nobody is here. */
  #waitEndsAt = 0;

  constructor(readonly durations: PhaseTicks = PHASE_TICKS) {}

  get phase(): MatchPhase {
    return this.#phase;
  }

  /** The tick at which the phase is due to end. 0 while an empty room waits. */
  get endsAt(): number {
    return this.#endsAt;
  }

  playerJoined(tick: number): void {
    if (this.#phase !== "waiting" || this.#waitEndsAt !== 0) return;
    this.#waitEndsAt = this.#endsAt = tick + this.durations.waiting;
  }

  /**
   * The phase to enter now, if any. Ask again after entering it: `filling` passes
   * straight on until bots exist (S5). `playing` ends by the match rules, not here.
   *
   * A countdown starts only with 2 connected players. After that a player whose
   * connection drops still counts while their slot is held.
   */
  next(tick: number, { slots, connected, capacity }: Attendance): MatchPhase | undefined {
    switch (this.#phase) {
      case "waiting":
        if (slots === 0) this.#waitEndsAt = this.#endsAt = 0;
        return connected >= MIN_PLAYERS && (slots >= capacity || tick >= this.#waitEndsAt) ? "filling" : undefined;
      case "filling":
        return "countdown";
      case "countdown":
        if (slots < MIN_PLAYERS) return "waiting"; // the only way back (R85-02-00)
        return tick >= this.#endsAt ? "playing" : undefined;
      case "ended":
        return tick >= this.#endsAt ? "disposed" : undefined;
      default:
        return undefined;
    }
  }

  enter(phase: MatchPhase, tick: number): void {
    this.#phase = phase;
    if (phase === "waiting") this.#endsAt = this.#waitEndsAt;
    else if (phase === "countdown") this.#endsAt = tick + this.durations.countdown;
    else if (phase === "playing") this.#endsAt = tick + MATCH_TICKS;
    else if (phase === "ended") this.#endsAt = tick + this.durations.ended;
    else this.#endsAt = tick;
  }
}
