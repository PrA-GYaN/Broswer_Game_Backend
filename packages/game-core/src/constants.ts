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
