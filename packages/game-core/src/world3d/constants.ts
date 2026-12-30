/**
 * Numbers of the 3D mode (Sprint 8). Provisional (Q-21): tune them here and nowhere else.
 *
 * Units are Classic's, about 50 to a metre, and speeds are per tick. x and z lie on the
 * ground and y points up, as in Three.js. A position is the middle of a player's feet.
 */
import { GUNS, PLAYER_RADIUS, type GunId, type GunProfile } from "../constants.js";

/** Bit of PlayerInput3d.actions, next to Classic's ACTION_FIRE and ACTION_RELOAD. */
export const ACTION_JUMP = 16;
/** Opens or closes the door whose switch is in reach. */
export const ACTION_USE = 32;
/** Looks through the scope for as long as it is held. Only the sniper has one. */
export const ACTION_SCOPE = 64;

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

/** Radius of the safe zone on the first map (ARENA_3D), as Classic's ZONE_RADII. */
export const ZONE_RADII_3D = [1010, 770, 570, 390, 240, 110] as const;
/** A pickup is collected from this far above or below it. */
export const PICKUP_REACH_Y = PLAYER_HEIGHT / 2;

export { PLAYER_RADIUS };

// --- Doors ------------------------------------------------------------------------
/** A switch works from this far away, measured from the middle of the body. */
export const USE_REACH = 120;
/** Ticks from one change of a door to the next: 1 s. */
export const DOOR_COOLDOWN_TICKS = 30;

// --- What a shot can hit (S10-T07), in heights above the feet -----------------------
export const HEAD_HEIGHT = 78;
export const HEAD_RADIUS = 12;
/** Up to here a body is an upright cylinder of PLAYER_RADIUS, and up to LEGS_TOP it is legs. */
export const BODY_TOP = 68;
export const LEGS_TOP = 36;

// --- Guns -------------------------------------------------------------------------
/** Longer than any line on any map: a shot has no range of its own. */
export const SHOT_LENGTH = 10_000;
/** The thickest wood a shot goes through, along its way, and the part of the damage it keeps. */
export const MAX_PIERCED = 60;
export const PIERCED_DAMAGE = 0.5;
/** How much of the unrest of running or jumping is gone after a tick of standing still: all of it after 4 (0.13 s). */
export const SETTLE_PER_TICK = 0.25;
/** Which way a long burst pulls, shot by shot: to the right, back, and to the left. */
export const SWAY_PATTERN = [0, 0, 0.1, 0.4, 0.8, 1, 0.7, 0.1, -0.5, -0.9, -1, -0.6] as const;

export interface DamageStep {
  /** The step holds up to this distance in units, itself included. */
  readonly upTo: number;
  readonly damage: number;
}

/** A gun of the 3D mode. Rate, magazine and recoil mean the same as in Classic's GunProfile. */
export interface Gun3dProfile extends Pick<GunProfile, "pellets" | "fireIntervalTicks" | "magazine" | "reloadTicks" | "recoil" | "maxRecoil" | "recoilRecovery"> {
  /** HP a pellet takes from the body, nearest step first. The last one holds for every distance. */
  readonly damage: readonly DamageStep[];
  readonly headFactor: number;
  readonly legFactor: number;
  /** Largest angle in radians between the aim and a first shot, standing still. */
  readonly spread: number;
  /** What running at full speed adds to it, until the player has settled, and what being in the air adds on top. */
  readonly runSpread: number;
  readonly airSpread: number;
  /** Recoil counts the shots of a burst. Each one adds this to the spread... */
  readonly recoilSpread: number;
  /** ...lifts the next shot by `climb` radians, for the first `climbShots`, and moves it sideways by up to `sway`. */
  readonly climb: number;
  readonly climbShots: number;
  readonly sway: number;
  /** The spread through the scope, after it has been up for `ticks`, and the part of the speed that is left. */
  readonly scope?: { readonly spread: number; readonly ticks: number; readonly speed: number };
}

/** 50 units are about a metre. */
const METRE = 50;
const steps = (...list: ReadonlyArray<readonly [metres: number, damage: number]>): DamageStep[] => list.map(([metres, damage]) => ({ upTo: metres * METRE, damage }));
const BURST = { recoil: 1, maxRecoil: 12 } as const;
const rate = ({ pellets, fireIntervalTicks, magazine, reloadTicks }: GunProfile) => ({ pellets, fireIntervalTicks, magazine, reloadTicks });

/**
 * The guns of the 3D mode; there is no laser. Shots hit at once and reach across the map
 * (ADR-014). Rate of fire, magazine and reload are Classic's unless given here; everything else is its own.
 * Tuned with `pnpm balance --mode fps` (S10-T14, Q-23).
 */
export const GUNS_3D: Readonly<Record<GunId, Gun3dProfile>> = {
  /** Accurate, also at a distance, and quick to reload. */
  pistol: {
    ...rate(GUNS.pistol), fireIntervalTicks: 7, damage: steps([30, 26], [Infinity, 22]), headFactor: 3, legFactor: 0.85,
    spread: 0.006, runSpread: 0.05, airSpread: 0.12,
    ...BURST, recoilRecovery: 0.08, recoilSpread: 0.004, climb: 0.012, climbShots: 6, sway: 0.004,
  },
  /** Fires very fast, and is the best on the move. Weak and wild far away. */
  smg: {
    ...rate(GUNS.smg), fireIntervalTicks: 4, damage: steps([15, 18], [30, 15], [Infinity, 12]), headFactor: 3, legFactor: 0.85,
    spread: 0.012, runSpread: 0.035, airSpread: 0.1,
    ...BURST, recoilRecovery: 0.12, recoilSpread: 0.004, climb: 0.01, climbShots: 8, sway: 0.03,
  },
  /** Deadly up close. The pellets reach as far as any shot, but few of them hit. */
  shotgun: {
    ...rate(GUNS.shotgun), fireIntervalTicks: 21, damage: steps([10, 14], [15, 9], [Infinity, 4]), headFactor: 2, legFactor: 0.85,
    spread: 0.09, runSpread: 0.02, airSpread: 0.05,
    recoil: 0, maxRecoil: 0, recoilRecovery: 0, recoilSpread: 0, climb: 0, climbShots: 0, sway: 0,
  },
  /** The same damage at every distance, and very slow to fire. It needs its scope and a steady stand. */
  sniper: {
    ...rate(GUNS.sniper), fireIntervalTicks: 60, damage: steps([Infinity, 90]), headFactor: 2, legFactor: 0.85,
    spread: 0.08, runSpread: 0.12, airSpread: 0.2,
    recoil: 0, maxRecoil: 0, recoilRecovery: 0, recoilSpread: 0, climb: 0, climbShots: 0, sway: 0,
    scope: { spread: 0.001, ticks: 8, speed: 0.4 },
  },
};
