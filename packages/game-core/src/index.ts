/**
 * game-core: the pure, deterministic simulation shared by the game server and
 * the browser client (SRS §6, S1-T01).
 *
 * Every export is a pure function of its arguments or a constant: no I/O, no
 * clock, no unseeded randomness, no Node or DOM APIs. The lint rules in
 * @arena/config/eslint/game-core enforce this in CI.
 */
export { ARENA_HEIGHT, ARENA_WIDTH, COLLISION_ITERATIONS, PLAYER_RADIUS, PLAYER_SPEED, TICK_MS, TICK_RATE } from "./constants.js";
export { resolveCollisions } from "./collision.js";
export { movePlayer } from "./move.js";
export { nextRandom, type RngState } from "./rng.js";
export { addPlayer, createState, hashState, removePlayer, step } from "./simulation.js";
export type { GameState, MoveVector, PlayerId, PlayerInput, PlayerState } from "./types.js";
