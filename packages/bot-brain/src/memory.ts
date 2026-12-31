import { FIRE_INTERVAL_TICKS, fireIntervalOf, nextRandom, type GameState, type PlayerId, type RngState, type WeaponId } from "@pragyan0000/arena-game-core";
import type { BotDifficulty } from "./difficulty.js";
import { STEADY, drifting, type Drift } from "./motion.js";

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
  /** Who it is after. */
  readonly targetId: PlayerId | undefined;
  /** What it does about them: go closer, circle them, or back off while it does. */
  readonly stance: "closing in" | "circling" | "backing off";
  /** The keys it holds down, and since when. */
  readonly keys: { readonly x: -1 | 0 | 1; readonly y: -1 | 0 | 1 };
  readonly keysSince: number;
  /** How far off its aim is. */
  readonly drift: Drift;
  /** How long after the weapon is ready the next shot comes. */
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
  const memory: BotMemory = {
    id,
    difficulty,
    reactionTicks: min + Math.floor(roll * (max - min + 1)),
    rng,
    seq: 0,
    seen: [],
    strafe: side < 0.5 ? 1 : -1,
    strafeUntil: 0,
    targetId: undefined,
    stance: "closing in",
    keys: { x: 0, y: 0 },
    keysSince: 0,
    drift: STEADY,
    fireDelay: 0,
    noticedShot: 0,
    noticedBullet: 0,
  };
  return withNextShot(memory, "laser", 0);
}

/** After a shot, at `tick`: when the next one comes, and how far off it will be. */
export function withNextShot(memory: BotMemory, weapon: WeaponId, tick: number): BotMemory {
  const [error, afterError] = nextRandom(memory.rng);
  const [delay, rng] = nextRandom(afterError);
  const { aimError, fireDelayTicks } = memory.difficulty;
  const fireDelay = Math.floor(delay * (fireDelayTicks + 1));
  const next = { yaw: (2 * error - 1) * aimError, pitch: 0 };
  return { ...memory, rng, fireDelay, drift: drifting(memory.drift, next, tick, tick + fireIntervalOf(weapon) + hesitation(weapon, fireDelay)) };
}

/** Its hesitation is meant for a laser. Whoever holds the trigger of a faster gun hesitates less. */
export const hesitation = (weapon: WeaponId, fireDelay: number): number => Math.floor(fireDelay * Math.min(1, fireIntervalOf(weapon) / FIRE_INTERVAL_TICKS));
