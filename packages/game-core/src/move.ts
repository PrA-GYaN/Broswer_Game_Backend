import { PLAYER_SPEED } from "./constants.js";
import type { PlayerInput, PlayerState } from "./types.js";

/**
 * Moves one player for one tick (S1-T05). Pure: returns a new player.
 *
 * The move vector is capped at length 1, so a diagonal is no faster than a
 * straight line. Velocity is the capped direction times PLAYER_SPEED, and the
 * position advances by that velocity. Aim is clamped to [-π, π].
 *
 * The protocol already rejects bad input; the guards here keep a NaN or an
 * infinity from ever reaching the shared state if a caller skips validation.
 */
export function movePlayer(player: PlayerState, input: PlayerInput): PlayerState {
  let dx = finiteOrZero(input.move.x);
  let dy = finiteOrZero(input.move.y);
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared > 1) {
    // Math.sqrt is exactly rounded (IEEE 754), unlike Math.hypot, so every engine agrees.
    const length = Math.sqrt(lengthSquared);
    dx /= length;
    dy /= length;
  }
  const vx = dx * PLAYER_SPEED;
  const vy = dy * PLAYER_SPEED;
  return {
    ...player,
    x: player.x + vx,
    y: player.y + vy,
    vx,
    vy,
    aim: Number.isFinite(input.aim) ? Math.min(Math.PI, Math.max(-Math.PI, input.aim)) : player.aim,
  };
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? value : 0;
}
