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
  /** It looks for a health pickup below this HP. */
  readonly healthSeekHp: number;
}

export const BOT_DIFFICULTIES = {
  easy: { reactionTicks: [11, 12], aimError: 0.35, fireDelayTicks: 20, dodgeChance: 0.1, healthSeekHp: 35 },
  normal: { reactionTicks: [8, 11], aimError: 0.2, fireDelayTicks: 10, dodgeChance: 0.3, healthSeekHp: 50 },
  hard: { reactionTicks: [6, 7], aimError: 0.08, fireDelayTicks: 2, dodgeChance: 0.6, healthSeekHp: 65 },
} as const satisfies Record<string, BotDifficulty>;

export type BotDifficultyName = keyof typeof BOT_DIFFICULTIES;
export const DEFAULT_BOT_DIFFICULTY: BotDifficultyName = "normal";
