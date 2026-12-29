/** Simulation rate in Hz (SRS §7.1). */
export const TICK_RATE = 30;

/** Fixed simulation timestep: 30 Hz (SRS §7.1). `step` never takes `dt`. */
export const TICK_MS = 1000 / TICK_RATE;

/**
 * Arena size in world units. The origin is the top-left corner; x grows to the
 * right and y grows downwards, as on screen.
 */
export const ARENA_WIDTH = 1600;
export const ARENA_HEIGHT = 900;

/** Every player is a circle of this radius. */
export const PLAYER_RADIUS = 20;

/**
 * Distance a player covers in one tick at full input (300 units per second at
 * 30 Hz). Speeds are per tick because the simulation never sees time.
 */
export const PLAYER_SPEED = 10;

/** Separation passes per tick. More passes settle crowds of players faster. */
export const COLLISION_ITERATIONS = 4;

/** Bits of PlayerInput.actions, the same values as the protocol's `Action`. */
export const ACTION_FIRE = 1;
export const ACTION_DASH = 2;
export const ACTION_SHIELD = 4;
export const ACTION_RELOAD = 8;

// --- Combat -------------------------------------------------------------------
// Provisional: the SRS gives no numbers (Q-01). Tune them here and nowhere else.
// Changing a dash value changes GOLDEN_HASH, and clients that predict with an
// older game-core get corrected, so release the package again.

/** HP a player joins with. */
export const MAX_HP = 100;

/** HP one laser hit takes: 4 hits to kill. */
export const LASER_DAMAGE = 25;
/** Reach of the laser in world units, from the shooter's centre to the edge of the target's circle. */
export const LASER_RANGE = 300;
/** Ticks from one accepted shot to the next: 3 shots per second. */
export const FIRE_INTERVAL_TICKS = 10;

/**
 * Distance per tick while dashing, 3 times the running speed. Keep it below
 * 2 * PLAYER_RADIUS, or two players dashing at each other could swap places
 * (see moveAndCollide).
 */
export const DASH_SPEED = 30;
/** Inputs a dash lasts for, so it covers 150 units in 5 ticks (167 ms). */
export const DASH_TICKS = 5;
/** Ticks from one accepted dash to the next: 3 s. */
export const DASH_COOLDOWN_TICKS = 90;

/** Ticks a shield blocks all damage for: 1 s. */
export const SHIELD_TICKS = 30;
/** Ticks from one accepted shield to the next (so it includes the shielded time): 5 s. */
export const SHIELD_COOLDOWN_TICKS = 150;

// --- Weapons --------------------------------------------------------------------
// Provisional (Q-20, ADR-012), and tuned with the bot matches of `pnpm balance`. A
// player picks one weapon before the match and keeps it. The laser's numbers are the
// LASER_, FIRE_INTERVAL_ and SHIELD_ constants above; only the laser has a shield.

/** Every weapon. The order is part of the state hash, so only add to the end. */
export const WEAPON_IDS = ["laser", "pistol", "smg", "shotgun", "sniper"] as const;
export type WeaponId = (typeof WEAPON_IDS)[number];
export type GunId = Exclude<WeaponId, "laser">;

export interface GunProfile {
  /** HP one bullet takes. A whole number, as HP is sent as one. */
  readonly damage: number;
  /** HP it takes instead from a target nearer than `closeRange`, measured along its path. */
  readonly closeDamage: number;
  readonly closeRange: number;
  /** Bullets per shot, each with a spread of its own. They cost one round together. */
  readonly pellets: number;
  /** Units the bullet flies in its first tick. */
  readonly speed: number;
  /** Air drag: the part of its speed a bullet loses every tick. speed / drag must be above `range`, or it would never get there. */
  readonly drag: number;
  /** Units after which the bullet is gone. */
  readonly range: number;
  /** Ticks from one accepted shot to the next. */
  readonly fireIntervalTicks: number;
  /** Shots until it has to reload, and how long that takes. */
  readonly magazine: number;
  readonly reloadTicks: number;
  /** Largest angle in radians between the aim and a bullet, for a first shot. */
  readonly spread: number;
  /** What each shot adds to the spread of the next one, at most `maxRecoil` in all, and how much of it is gone every tick. */
  readonly recoil: number;
  readonly maxRecoil: number;
  readonly recoilRecovery: number;
}

export const GUNS: Readonly<Record<GunId, GunProfile>> = {
  /** Accurate and quick to reload, but low damage. */
  pistol: {
    damage: 16, closeDamage: 16, closeRange: 0, pellets: 1,
    speed: 36, drag: 0.02, range: 480,
    fireIntervalTicks: 8, magazine: 12, reloadTicks: 30,
    spread: 0.015, recoil: 0.012, maxRecoil: 0.05, recoilRecovery: 0.001,
  },
  /** Fires very fast, but its bullets are weak, inaccurate and don't get far. */
  smg: {
    damage: 11, closeDamage: 11, closeRange: 0, pellets: 1,
    speed: 32, drag: 0.03, range: 320,
    fireIntervalTicks: 3, magazine: 30, reloadTicks: 45,
    spread: 0.06, recoil: 0.015, maxRecoil: 0.1, recoilRecovery: 0.002,
  },
  /** Deadly up close, useless far away and slow to reload. */
  shotgun: {
    damage: 12, closeDamage: 12, closeRange: 0, pellets: 8,
    speed: 34, drag: 0.06, range: 250,
    fireIntervalTicks: 24, magazine: 4, reloadTicks: 80,
    spread: 0.24, recoil: 0, maxRecoil: 0, recoilRecovery: 0,
  },
  /** A fast bullet with a long range and high damage, but very slow to fire and weak up close. */
  sniper: {
    damage: 60, closeDamage: 25, closeRange: 300, pellets: 1,
    speed: 75, drag: 0.01, range: 800,
    fireIntervalTicks: 90, magazine: 4, reloadTicks: 75,
    spread: 0.004, recoil: 0, maxRecoil: 0, recoilRecovery: 0,
  },
};

/** The longest head start a new bullet can get for its shooter's delay: 3 ticks, 100 ms. */
export const MAX_HEAD_START_TICKS = 3;

// --- Match rules ----------------------------------------------------------------
// Provisional too (Q-01, ADR-011), except where the comment names the SRS.

/** The only map: the whole arena, with no obstacles. The id is stored with every match, so never reuse it for another layout. */
export const ARENA_MAP = { id: "arena-01", width: ARENA_WIDTH, height: ARENA_HEIGHT } as const;

/** Length of a match: 3 minutes (SRS §3). */
export const MATCH_TICKS = 180 * TICK_RATE;

/** The safe zone shrinks this often: every 30 s (SRS §3). */
export const ZONE_SHRINK_INTERVAL_TICKS = 30 * TICK_RATE;
/**
 * Radius of the safe zone from the start of the match and after each shrink. It
 * is a circle around the centre of the arena. The first one covers every corner,
 * and the last one stays until the end.
 */
export const ZONE_RADII = [920, 700, 520, 360, 220, 100] as const;
/**
 * HP a player outside the zone loses each tick: 30 per second. A whole number, as
 * HP is sent as one. No shrink moves the edge by more than 220 units, so running
 * back in costs at most about 22 HP.
 */
export const ZONE_DAMAGE_PER_TICK = 1;

/** Every pickup is a circle of this radius. A player collects it by touching it. */
export const PICKUP_RADIUS = 15;
/** The pickups a match starts with. A collected one comes back somewhere else. */
export const MATCH_PICKUPS = ["health", "health", "health", "cooldown_reset", "cooldown_reset"] as const;
/** Ticks from collecting a pickup to its replacement: 10 s. */
export const PICKUP_RESPAWN_TICKS = 10 * TICK_RATE;
/** HP a health pickup restores, up to MAX_HP. */
export const HEALTH_PICKUP_HP = 40;

/** Points for each elimination (SRS §3). */
export const ELIMINATION_SCORE = 100;
/** Survival bonus: points for each full second survived, so at most 180. */
export const SURVIVAL_SCORE_PER_SECOND = 1;
/** Bonus for the only player left alive at the end. */
export const LAST_STANDING_SCORE = 100;
