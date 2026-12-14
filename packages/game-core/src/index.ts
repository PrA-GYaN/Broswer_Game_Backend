/**
 * game-core: pure, deterministic simulation (SRS §6).
 * Sprint 0 skeleton: only the fixed timestep and the seeded RNG contract exist.
 * Real movement, collisions and abilities arrive in Sprint 1 (M1).
 */

/** Fixed simulation timestep: 30 Hz (SRS §7.1). `step` never takes `dt`. */
export const TICK_MS = 1000 / 30;

export interface RngState {
  seed: number;
}

/** Mulberry32: a small seeded PRNG whose state lives inside the game state. */
export function nextRandom(rng: RngState): [value: number, next: RngState] {
  let t = (rng.seed + 0x6d2b79f5) | 0;
  const nextSeed = t;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return [value, { seed: nextSeed }];
}

export interface GameState {
  tick: number;
  rng: RngState;
}

export function createState(seed: number): GameState {
  return { tick: 0, rng: { seed } };
}

/** Advance one fixed tick. Pure: returns a new state. */
export function step(state: GameState): GameState {
  const [, rng] = nextRandom(state.rng);
  return { tick: state.tick + 1, rng };
}

/** Stable hash of a state, used by the determinism test. */
export function hashState(state: GameState): string {
  return `${state.tick}:${state.rng.seed >>> 0}`;
}
