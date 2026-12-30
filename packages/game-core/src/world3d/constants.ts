/**
 * Numbers of the 3D mode (Sprint 8). Provisional (Q-21): tune them here and nowhere else.
 *
 * Units are Classic's, about 50 to a metre, and speeds are per tick. x and z lie on the
 * ground and y points up, as in Three.js. A position is the middle of a player's feet.
 */
import { GUNS, PLAYER_RADIUS, type GunId, type GunProfile } from "../constants.js";

/** Bit of PlayerInput3d.actions, next to Classic's ACTION_FIRE and ACTION_RELOAD. */
export const ACTION_JUMP = 16;

export const PLAYER_HEIGHT = 90;
/** Where a player looks and shoots from, above their feet. */
export const EYE_HEIGHT = 80;

/** What falling adds to a player's speed every tick. */
export const GRAVITY = 1;
/** Speed upwards at the start of a jump. The first tick already loses GRAVITY, so a jump is 55 high: enough for a crate of 50. */
export const JUMP_SPEED = 11;
export const MAX_FALL_SPEED = 40;
/** A player on the ground follows it down by this much per tick, so running down a ramp is not a series of falls. */
export const GROUND_SNAP = 12;
/** How far two players who overlap are pushed apart in one pass, at most, each. */
export const MAX_PUSH = 5;

/** The steepest aim up or down, in radians: just under straight up. */
export const MAX_PITCH = 1.55;

/**
 * Without input a player in the air hangs there for this many ticks at most, 200 ms, and then
 * falls. Up to that, a late input finds them where their client expects them. Inputs that
 * come after all make up for it, so nobody can glide by leaving some out.
 */
export const MAX_AIR_DEBT = 6;

/** Radius of the safe zone, as Classic's ZONE_RADII. The first one covers every corner of this larger map. */
export const ZONE_RADII_3D = [1010, 770, 570, 390, 240, 110] as const;
/** A pickup is collected from this far above or below it. */
export const PICKUP_REACH_Y = PLAYER_HEIGHT / 2;

/** What gravity adds to a bullet's speed every tick. */
export const BULLET_GRAVITY = 0.6;

export { PLAYER_RADIUS };

/**
 * The guns of the 3D mode; there is no laser. The numbers are Classic's, except:
 * - The sniper reaches across this larger map, far enough for its drop to matter.
 * - Damage, tuned with `pnpm balance --mode fps` (S9-T04). Walls bring players close together,
 *   where the sniper was helpless and the shotgun and SMG won too often.
 *
 * Clients draw bullets and predict reloads from the other numbers. Only damage can change
 * without a new client.
 */
export const GUNS_3D: Readonly<Record<GunId, GunProfile>> = {
  ...GUNS,
  pistol: { ...GUNS.pistol, damage: 15, closeDamage: 15 },
  smg: { ...GUNS.smg, damage: 9, closeDamage: 9 },
  shotgun: { ...GUNS.shotgun, damage: 10, closeDamage: 10 },
  sniper: { ...GUNS.sniper, range: 1200, damage: 75, closeDamage: 45 },
};
