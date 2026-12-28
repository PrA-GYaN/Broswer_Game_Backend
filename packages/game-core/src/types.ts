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
  /** Ability bitmask: ACTION_FIRE, ACTION_DASH, ACTION_SHIELD. Other bits are ignored. */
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
  /** From MAX_HP down to 0. */
  readonly hp: number;
  /** False once HP has reached 0. A dead player can't move or act, but is still in the way. */
  readonly alive: boolean;
  /** First tick at which the next shot, dash and shield are accepted. */
  readonly fireReadyAt: number;
  readonly dashReadyAt: number;
  readonly shieldReadyAt: number;
  /** The shield blocks damage on every tick before this one (see isShielded). */
  readonly shieldUntil: number;
  /** Inputs left in the current dash, and its direction (a unit vector). 0 when not dashing. */
  readonly dashTicksLeft: number;
  readonly dashX: number;
  readonly dashY: number;
}

/** What became of the actions in one input: three bitmasks that never overlap. */
export interface ActionResult {
  readonly accepted: number;
  /** Refused because the fire interval or a cooldown was still running. */
  readonly onCooldown: number;
  /** Refused because the player is dead. */
  readonly whileDead: number;
}

/** A circle a shot can hit: a player's position, now or at an earlier tick. */
export interface Hitbox {
  readonly id: PlayerId;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

export interface GameState {
  readonly tick: number;
  readonly rng: RngState;
  /** Sorted by id, so every pass over the players runs in the same order. */
  readonly players: readonly PlayerState[];
}
