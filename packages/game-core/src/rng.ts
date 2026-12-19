/** Seeded RNG state. It lives inside the game state so a replay draws the same numbers. */
export interface RngState {
  readonly seed: number;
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
