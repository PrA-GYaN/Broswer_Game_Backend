/**
 * The phases of a match room and when they change (SRS §8.1, S4-T07 to S4-T10,
 * bots S5-T04). Counted in server ticks, so tests can run through it by hand.
 *
 *   waiting → filling → countdown → playing → ended → disposed
 *
 * It only decides. ArenaMatchRoom asks it once per tick and does the rest:
 * adding bots, locking the room, starting the match, disconnecting everyone.
 */
import { MATCH_TICKS, TICK_RATE } from "@pragyan0000/arena-game-core";
import type { MatchPhase } from "@pragyan0000/arena-protocol";

/** Humans a match needs when no bots play along. With bots, one is enough. */
export const MIN_PLAYERS_WITHOUT_BOTS = 2;

export interface PhaseTicks {
  /** From the first join, at most. */
  readonly waiting: number;
  readonly countdown: number;
  /** The same two for somebody who is still alone, and will play against bots. */
  readonly waitingAlone: number;
  readonly countdownAlone: number;
  /** How long the results stay up. */
  readonly ended: number;
}
/** 10 s and 5 s. Alone 5 s and 3 s, so that a lone player is playing about 15 s after opening the website. */
export const PHASE_TICKS: PhaseTicks = {
  waiting: 10 * TICK_RATE,
  countdown: 5 * TICK_RATE,
  waitingAlone: 5 * TICK_RATE,
  countdownAlone: 3 * TICK_RATE,
  ended: 10 * TICK_RATE,
};
/** The host of a private room is alone at first, but has invited people: they get the full time. */
export const PRIVATE_PHASE_TICKS: PhaseTicks = { ...PHASE_TICKS, waitingAlone: PHASE_TICKS.waiting, countdownAlone: PHASE_TICKS.countdown };

/** The humans in the room. Bots never count. */
export interface Attendance {
  /** Humans with a slot, including slots held for one who lost their connection. */
  readonly slots: number;
  /** Humans with a connection. */
  readonly connected: number;
  readonly capacity: number;
  readonly botsEnabled: boolean;
}

export class MatchLifecycle {
  #phase: MatchPhase = "waiting";
  #endsAt = 0;
  /** The tick of the first join, kept if the countdown is called off. Undefined: nobody is here. */
  #firstJoin: number | undefined;
  #alone = false;

  constructor(readonly durations: PhaseTicks = PHASE_TICKS) {}

  get phase(): MatchPhase {
    return this.#phase;
  }

  /** The tick at which the phase is due to end. 0 while waiting without a known end: for a first or second player. */
  get endsAt(): number {
    return this.#endsAt;
  }

  playerJoined(tick: number): void {
    if (this.#phase === "waiting") this.#firstJoin ??= tick;
  }

  /**
   * The phase to enter now, if any. Ask again after entering it: `filling` passes
   * straight on. `playing` ends by the match rules, not here.
   *
   * A countdown starts only with enough connected players. After that a player
   * whose connection drops still counts while their slot is held.
   */
  next(tick: number, { slots, connected, capacity, botsEnabled }: Attendance): MatchPhase | undefined {
    const needed = botsEnabled ? 1 : MIN_PLAYERS_WITHOUT_BOTS;
    switch (this.#phase) {
      case "waiting": {
        if (slots === 0) this.#firstJoin = undefined;
        this.#alone = slots === 1;
        const { waiting, waitingAlone } = this.durations;
        const ready = this.#firstJoin !== undefined && connected >= needed;
        this.#endsAt = ready ? this.#firstJoin! + (this.#alone ? waitingAlone : waiting) : 0;
        return ready && (slots >= capacity || tick >= this.#endsAt) ? "filling" : undefined;
      }
      case "filling":
        return "countdown";
      case "countdown":
        if (slots < needed) return "waiting"; // the only way back (R85-02-00)
        return tick >= this.#endsAt ? "playing" : undefined;
      case "ended":
        return tick >= this.#endsAt ? "disposed" : undefined;
      default:
        return undefined;
    }
  }

  enter(phase: MatchPhase, tick: number): void {
    this.#phase = phase;
    if (phase === "waiting") this.#endsAt = 0; // `next` works it out
    else if (phase === "countdown") this.#endsAt = tick + (this.#alone ? this.durations.countdownAlone : this.durations.countdown);
    else if (phase === "playing") this.#endsAt = tick + MATCH_TICKS;
    else if (phase === "ended") this.#endsAt = tick + this.durations.ended;
    else this.#endsAt = tick;
  }
}
