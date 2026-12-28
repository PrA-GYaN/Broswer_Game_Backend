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
