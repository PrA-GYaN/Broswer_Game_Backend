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
  ACTION_RELOAD,
  ACTION_SHIELD,
  ARENA_HEIGHT,
  ARENA_MAP,
  ARENA_WIDTH,
  COLLISION_ITERATIONS,
  DASH_COOLDOWN_TICKS,
  DASH_SPEED,
  DASH_TICKS,
  ELIMINATION_SCORE,
  FIRE_INTERVAL_TICKS,
  GUNS,
  HEALTH_PICKUP_HP,
  LASER_DAMAGE,
  LASER_RANGE,
  LAST_STANDING_SCORE,
  MATCH_TICKS,
  MAX_HEAD_START_TICKS,
  MAX_HP,
  MATCH_PICKUPS,
  PICKUP_RADIUS,
  PICKUP_RESPAWN_TICKS,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  SHIELD_COOLDOWN_TICKS,
  SHIELD_TICKS,
  SURVIVAL_SCORE_PER_SECOND,
  TICK_MS,
  TICK_RATE,
  WEAPON_IDS,
  ZONE_DAMAGE_PER_TICK,
  ZONE_RADII,
  ZONE_SHRINK_INTERVAL_TICKS,
  type GunId,
  type GunProfile,
  type WeaponId,
} from "./constants.js";
export { advanceBullets, bulletDistance, clearBullets, fireGun, type BulletsResult, type ShotResult } from "./bullets.js";
export { applyActions, castLaser, fireIntervalOf, gunOf, hitboxOf, hurtPlayer, isShielded, recoilAt } from "./combat.js";
export { resolveCollisions } from "./collision.js";
export { abandonMatch, checkMatchEnd, standings, startMatch, updateMatch } from "./match.js";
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
  idleTick,
  removePlayer,
  step,
  stepWithActions,
  type TickResult,
} from "./simulation.js";
export { isOutsideZone, nextZoneShrink, zoneAt } from "./zone.js";
export type {
  ActionResult,
  Bullet,
  BulletEnd,
  BulletEndReason,
  GameState,
  GunsState,
  Hitbox,
  MatchEndReason,
  MatchState,
  MoveVector,
  Participant,
  Pickup,
  PickupKind,
  PlayerId,
  PlayerInput,
  PlayerState,
  Standing,
  Zone,
} from "./types.js";
// The 3D mode (Sprint 8). Nothing above depends on it. A position is the middle of a player's feet, and y points up.
export {
  ACTION_JUMP,
  BULLET_GRAVITY,
  EYE_HEIGHT,
  GRAVITY,
  GUNS_3D,
  JUMP_SPEED,
  MAX_AIR_DEBT,
  MAX_FALL_SPEED,
  MAX_PITCH,
  PLAYER_HEIGHT,
  ZONE_RADII_3D,
} from "./world3d/constants.js";
export { hasFallenOut, moveBody, restBody, separateBodies, spawnBody } from "./world3d/body.js";
export { advanceBullets3d, bulletAt3d, fireGun3d } from "./world3d/bullets.js";
export { ARENA_3D, type Map3d, type MapBox, type MapRamp, type MapSolid } from "./world3d/map.js";
export { isOutsideZone3d, nextZoneShrink3d, randomPickupPlace3d, startMatch3d, updateMatch3d, zoneAt3d } from "./world3d/match.js";
export {
  addPlayer3d,
  advanceGuns3d,
  advancePlayerWithActions3d,
  clearBullets3d,
  createState3d,
  damagePlayer3d,
  hashState3d,
  idleTick3d,
  removePlayer3d,
  shoot3d,
  stepWithActions3d,
  type BulletsResult3d,
  type TickResult3d,
} from "./world3d/simulation.js";
export { createWorld3d, trace, type Hit, type World3d } from "./world3d/trace.js";
export type { Body, Bullet3d, BulletEnd3d, GameState3d, MatchState3d, Pickup3d, PlayerInput3d, PlayerState3d, Vec3, Zone3d } from "./world3d/types.js";
