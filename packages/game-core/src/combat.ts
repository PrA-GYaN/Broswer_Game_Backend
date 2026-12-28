/**
 * Combat rules (Sprint 3, ADR-003): which actions are accepted, what a laser
 * hits and what damage does. Pure functions; time is counted in ticks.
 *
 * Only the server casts lasers and applies damage. The browser client can use
 * applyActions (through step) to predict its own dash, shield and fire rate.
 */
import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_SHIELD,
  DASH_COOLDOWN_TICKS,
  FIRE_INTERVAL_TICKS,
  LASER_RANGE,
  PLAYER_RADIUS,
  SHIELD_COOLDOWN_TICKS,
  SHIELD_TICKS,
} from "./constants.js";
import { startDash } from "./move.js";
import type { ActionResult, Hitbox, PlayerInput, PlayerState } from "./types.js";

const ALL_ACTIONS = ACTION_FIRE | ACTION_DASH | ACTION_SHIELD;

/**
 * Judges the actions of one input at `tick` and starts the accepted ones. Each
 * action is judged on its own, so refusing one affects neither the others nor
 * the input's movement.
 *
 * Cooldowns are stored as the tick at which the action is ready again. A second
 * input in the same tick therefore sees the cooldown the first one started.
 */
export function applyActions(player: PlayerState, input: PlayerInput, tick: number): [player: PlayerState, result: ActionResult] {
  const asked = input.actions & ALL_ACTIONS;
  if (!player.alive) return [player, { accepted: 0, onCooldown: 0, whileDead: asked }];

  let next = player;
  let accepted = 0;
  if (asked & ACTION_FIRE && tick >= player.fireReadyAt) {
    accepted |= ACTION_FIRE;
    next = { ...next, fireReadyAt: tick + FIRE_INTERVAL_TICKS };
  }
  if (asked & ACTION_DASH && tick >= player.dashReadyAt) {
    accepted |= ACTION_DASH;
    next = { ...startDash(next, input), dashReadyAt: tick + DASH_COOLDOWN_TICKS };
  }
  if (asked & ACTION_SHIELD && tick >= player.shieldReadyAt) {
    accepted |= ACTION_SHIELD;
    next = { ...next, shieldUntil: tick + SHIELD_TICKS, shieldReadyAt: tick + SHIELD_COOLDOWN_TICKS };
  }
  return [next, { accepted, onCooldown: asked & ~accepted, whileDead: 0 }];
}

/** Whether the player's shield is up at `tick`. */
export function isShielded(player: Pick<PlayerState, "shieldUntil">, tick: number): boolean {
  return tick < player.shieldUntil;
}

/**
 * Applies damage to one player at `tick`. A shield blocks all of it. HP stops
 * at 0, which kills the player and ends their dash. A dead or shielded player
 * is returned as is (the same object).
 */
export function hurtPlayer(player: PlayerState, damage: number, tick: number): PlayerState {
  return isShielded(player, tick) ? player : loseHp(player, damage);
}

/** Takes HP from a player whatever their shield: the zone's damage. A dead player is returned as is. */
export function loseHp(player: PlayerState, damage: number): PlayerState {
  if (!player.alive) return player;
  const hp = Math.max(0, player.hp - damage);
  if (hp > 0) return { ...player, hp };
  return { ...player, hp, alive: false, vx: 0, vy: 0, dashTicksLeft: 0 };
}

export function hitboxOf(player: PlayerState): Hitbox {
  return { id: player.id, x: player.x, y: player.y, radius: PLAYER_RADIUS };
}

/**
 * The nearest target a laser hits, or undefined (S3-T02). It has no side
 * effects and knows nothing about the live game: the caller chooses the
 * targets, so it works the same on positions recorded in the past.
 *
 * The laser starts at `origin` and reaches `range`. Touching a circle's edge
 * counts, at the side or at full range, and a circle the laser starts inside is
 * hit whatever the direction. If two targets are equally near, the first in
 * `targets` is hit.
 */
export function castLaser(origin: { readonly x: number; readonly y: number }, aim: number, targets: readonly Hitbox[], range = LASER_RANGE): Hitbox | undefined {
  const dirX = Math.cos(aim);
  const dirY = Math.sin(aim);
  let nearest: Hitbox | undefined;
  let nearestDistance = Infinity;
  for (const target of targets) {
    const distance = distanceToCircle(target.x - origin.x, target.y - origin.y, dirX, dirY, target.radius);
    if (distance <= range && distance < nearestDistance) {
      nearest = target;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/** How far along a ray from (0, 0) a circle centred at (x, y) begins. Infinity if the ray misses it. */
function distanceToCircle(x: number, y: number, dirX: number, dirY: number, radius: number): number {
  if (x * x + y * y <= radius * radius) return 0;
  const along = x * dirX + y * dirY;
  const aside = x * dirY - y * dirX;
  if (along < 0 || Math.abs(aside) > radius) return Infinity;
  return along - Math.sqrt(radius * radius - aside * aside);
}
