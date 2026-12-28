/**
 * game-core: the pure, deterministic simulation shared by the game server and
 * the browser client (SRS §6, S1-T01).
 *
 * Every export is a pure function of its arguments or a constant: no I/O, no
 * clock, no unseeded randomness, no Node or DOM APIs. The lint rules in
 * @arena/config/eslint/game-core enforce this in CI.
 */
export {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_SHIELD,
  ARENA_HEIGHT,
  ARENA_WIDTH,
  COLLISION_ITERATIONS,
  DASH_COOLDOWN_TICKS,
  DASH_SPEED,
  DASH_TICKS,
  FIRE_INTERVAL_TICKS,
  LASER_DAMAGE,
  LASER_RANGE,
  MAX_HP,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  SHIELD_COOLDOWN_TICKS,
  SHIELD_TICKS,
  TICK_MS,
  TICK_RATE,
} from "./constants.js";
export { applyActions, castLaser, hitboxOf, hurtPlayer, isShielded } from "./combat.js";
export { resolveCollisions } from "./collision.js";
export { movePlayer } from "./move.js";
export { nextRandom, type RngState } from "./rng.js";
export {
  addPlayer,
  advancePlayer,
  advancePlayerWithActions,
  createPlayer,
  createState,
  damagePlayer,
  hashState,
  removePlayer,
  step,
  stepWithActions,
  type TickResult,
} from "./simulation.js";
export type { ActionResult, GameState, Hitbox, MoveVector, PlayerId, PlayerInput, PlayerState } from "./types.js";
