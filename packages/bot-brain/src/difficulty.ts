/** How good a bot is (BOT-04, S5-T03). Every number a bot's skill depends on is here. How it uses its weapon is in weapons.ts. */

export interface BotDifficulty {
  /**
   * Ticks a bot is behind in what it knows about the others: its reaction time.
   * Each bot draws its own from this range. SRS §8.2 asks for 200 to 400 ms, 6 to 12 ticks.
   */
  readonly reactionTicks: readonly [min: number, max: number];
  /** Largest aiming error, in radians, up to the range of the laser. Beyond it the error stays the same in units. Each shot draws its own. */
  readonly aimError: number;
  /** Ticks a bot waits after its weapon is ready, at most. Each shot draws its own. Less for guns that fire faster than the laser. */
  readonly fireDelayTicks: number;
  /** Chance to dodge a shot it has noticed, by dashing or raising the shield. */
  readonly dodgeChance: number;
  /** The same in 3D, where shots hit at once and reach across the map: there the error in units still grows with the distance. */
  readonly aimError3d: number;
  /** The part of a burst's climb it holds against. 3D only. */
  readonly recoilControl: number;
  /** It looks for a health pickup below this HP. */
  readonly healthSeekHp: number;
}

export const BOT_DIFFICULTIES = {
  easy: { reactionTicks: [11, 12], aimError: 0.35, fireDelayTicks: 20, dodgeChance: 0.1, aimError3d: 0.85, recoilControl: 0.2, healthSeekHp: 35 },
  normal: { reactionTicks: [8, 11], aimError: 0.13, fireDelayTicks: 10, dodgeChance: 0.3, aimError3d: 0.64, recoilControl: 0.5, healthSeekHp: 50 },
  hard: { reactionTicks: [6, 7], aimError: 0.05, fireDelayTicks: 2, dodgeChance: 0.6, aimError3d: 0.4, recoilControl: 0.85, healthSeekHp: 65 },
} as const satisfies Record<string, BotDifficulty>;

export type BotDifficultyName = keyof typeof BOT_DIFFICULTIES;
export const DEFAULT_BOT_DIFFICULTY: BotDifficultyName = "normal";
