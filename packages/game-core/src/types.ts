import type { RngState } from "./rng.js";

/** A player's id. The game server uses the Colyseus session id. */
export type PlayerId = string;

/** Movement direction from WASD (or a stick): each axis in [-1, 1], y grows downwards. */
export interface MoveVector {
  readonly x: number;
  readonly y: number;
}

/**
 * What a player asks for during one tick. The protocol's InputMsg carries the
 * same fields (plus seq and viewTick), so a validated InputMsg can be passed
 * as is. There is no position here: only the simulation moves players.
 */
export interface PlayerInput {
  readonly move: MoveVector;
  /** Aim angle in radians, in [-π, π]. */
  readonly aim: number;
  /** Ability bitmask (FIRE=1, DASH=2, SHIELD=4). Unused until abilities arrive (S3). */
  readonly actions: number;
}

export interface PlayerState {
  readonly id: PlayerId;
  readonly x: number;
  readonly y: number;
  /** Velocity in units per tick. */
  readonly vx: number;
  readonly vy: number;
  readonly aim: number;
}

export interface GameState {
  readonly tick: number;
  readonly rng: RngState;
  /** Sorted by id, so every pass over the players runs in the same order. */
  readonly players: readonly PlayerState[];
}
