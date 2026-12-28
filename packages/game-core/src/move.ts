import { DASH_SPEED, DASH_TICKS, PLAYER_SPEED } from "./constants.js";
import type { MoveVector, PlayerInput, PlayerState } from "./types.js";

/**
 * Moves one player for one input (S1-T05, S3-T03). Pure: returns a new player.
 *
 * The move vector is capped at length 1, so a diagonal is no faster than a
 * straight line. Velocity is the capped direction times PLAYER_SPEED, and the
 * position advances by that velocity. Aim is clamped to [-π, π].
 *
 * During a dash the player moves at DASH_SPEED in the dash's direction instead,
 * whatever the move vector says, and the dash gets one input shorter. A dash is
 * counted in inputs rather than ticks, so it covers the same distance on the
 * client that predicts it and on the server, however late the inputs arrive.
 *
 * A dead player stays where they are.
 *
 * The protocol already rejects bad input; the guards here keep a NaN or an
 * infinity from ever reaching the shared state if a caller skips validation.
 */
export function movePlayer(player: PlayerState, input: PlayerInput): PlayerState {
  if (!player.alive) return standStill(player);
  const dashing = player.dashTicksLeft > 0;
  const direction = dashing ? { x: player.dashX, y: player.dashY } : cappedMove(input);
  const speed = dashing ? DASH_SPEED : PLAYER_SPEED;
  const vx = direction.x * speed;
  const vy = direction.y * speed;
  return {
    ...player,
    x: player.x + vx,
    y: player.y + vy,
    vx,
    vy,
    aim: aimOf(player, input),
    dashTicksLeft: dashing ? player.dashTicksLeft - 1 : 0,
  };
}

/** A player whose input hasn't arrived, or who is dead: no movement, everything else kept. */
export function standStill(player: PlayerState): PlayerState {
  return { ...player, vx: 0, vy: 0 };
}

/** Starts a dash in the direction of the movement keys, or towards the aim if none is held. The input's own movement is its first step. */
export function startDash(player: PlayerState, input: PlayerInput): PlayerState {
  const { x, y } = cappedMove(input);
  const length = Math.sqrt(x * x + y * y);
  const aim = aimOf(player, input);
  const direction = length > 0 ? { x: x / length, y: y / length } : { x: Math.cos(aim), y: Math.sin(aim) };
  return { ...player, dashTicksLeft: DASH_TICKS, dashX: direction.x, dashY: direction.y };
}

/** The input's move vector, at most 1 long. */
function cappedMove(input: PlayerInput): MoveVector {
  const x = finiteOrZero(input.move.x);
  const y = finiteOrZero(input.move.y);
  const lengthSquared = x * x + y * y;
  if (lengthSquared <= 1) return { x, y };
  // Math.sqrt is exactly rounded (IEEE 754), unlike Math.hypot, so every engine agrees.
  const length = Math.sqrt(lengthSquared);
  return { x: x / length, y: y / length };
}

function aimOf(player: PlayerState, input: PlayerInput): number {
  return Number.isFinite(input.aim) ? Math.min(Math.PI, Math.max(-Math.PI, input.aim)) : player.aim;
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? value : 0;
}
