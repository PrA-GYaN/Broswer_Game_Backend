import { nextRandom, type GameState, type PlayerId, type RngState } from "@pragyan0000/arena-game-core";
import type { BotDifficulty } from "./difficulty.js";

/** Everything a bot carries from one tick to the next. Never changed in place. */
export interface BotMemory {
  readonly id: PlayerId;
  readonly difficulty: BotDifficulty;
  readonly reactionTicks: number;
  readonly rng: RngState;
  /** seq of the last input. */
  readonly seq: number;
  /** The last states it saw, oldest first: it knows the others only as they were `reactionTicks` ago. */
  readonly seen: readonly GameState[];
  /** Which way round it circles its target, and until when. */
  readonly strafe: 1 | -1;
  readonly strafeUntil: number;
  /** The next shot: how far off it will be, and how long after the weapon is ready it comes. */
  readonly aimOffset: number;
  readonly fireDelay: number;
  /** The last enemy shot it noticed, by the tick the shooter can fire again. It decides about each shot once. */
  readonly noticedShot: number;
  /** The newest bullet it has seen, by id. */
  readonly noticedBullet: number;
}

/** A new bot. Bots of one match share its seed; the id makes each one's random numbers its own. */
export function createBotMemory(id: PlayerId, matchSeed: number, difficulty: BotDifficulty): BotMemory {
  let seed = matchSeed | 0;
  for (let i = 0; i < id.length; i++) seed = Math.imul(seed ^ id.charCodeAt(i), 0x01000193);
  const [min, max] = difficulty.reactionTicks;
  const [roll, afterReaction] = nextRandom({ seed });
  const [side, rng] = nextRandom(afterReaction);
  return withNextShot({
    id,
    difficulty,
    reactionTicks: min + Math.floor(roll * (max - min + 1)),
    rng,
    seq: 0,
    seen: [],
    strafe: side < 0.5 ? 1 : -1,
    strafeUntil: 0,
    aimOffset: 0,
    fireDelay: 0,
    noticedShot: 0,
    noticedBullet: 0,
  });
}

/** Draws the error and the delay of the next shot. */
export function withNextShot(memory: BotMemory): BotMemory {
  const [error, afterError] = nextRandom(memory.rng);
  const [delay, rng] = nextRandom(afterError);
  const { aimError, fireDelayTicks } = memory.difficulty;
  return { ...memory, rng, aimOffset: (2 * error - 1) * aimError, fireDelay: Math.floor(delay * (fireDelayTicks + 1)) };
}
