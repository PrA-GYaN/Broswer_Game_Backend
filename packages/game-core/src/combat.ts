/**
 * Combat rules (Sprint 3, ADR-003): which actions are accepted, what a laser
 * hits and what damage does. Pure functions; time is counted in ticks. Bullets
 * are in bullets.ts.
 *
 * Only the server casts lasers and applies damage. The browser client can use
 * applyActions (through step) to predict its own dash, shield, fire rate, ammo,
 * reload and recoil.
 */
import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_RELOAD,
  ACTION_SHIELD,
  DASH_COOLDOWN_TICKS,
  FIRE_INTERVAL_TICKS,
  GUNS,
  LASER_RANGE,
  PLAYER_RADIUS,
  SHIELD_COOLDOWN_TICKS,
  SHIELD_TICKS,
  type GunProfile,
  type WeaponId,
} from "./constants.js";
import { startDash } from "./move.js";
import type { ActionResult, Hitbox, PlayerInput, PlayerState } from "./types.js";

const LASER_ACTIONS = ACTION_FIRE | ACTION_DASH | ACTION_SHIELD;
const GUN_ACTIONS = LASER_ACTIONS | ACTION_RELOAD;

/**
 * Judges the actions of one input at `tick` and starts the accepted ones. Each
 * action is judged on its own, so refusing one affects neither the others nor
 * the input's movement.
 *
 * Cooldowns are stored as the tick at which the action is ready again. A second
 * input in the same tick therefore sees the cooldown the first one started.
 *
 * A gun fires only with a round in the magazine and never during a reload. The
 * last round starts a reload by itself, and RELOAD starts one sooner. There is no
 * shield with a gun, and nothing to reload in a laser: its RELOAD is ignored.
 */
export function applyActions(player: PlayerState, input: PlayerInput, tick: number): [player: PlayerState, result: ActionResult] {
  const gun = gunOf(player);
  const asked = input.actions & (gun ? GUN_ACTIONS : LASER_ACTIONS);
  if (!player.alive) return [player, { accepted: 0, onCooldown: 0, whileDead: asked }];

  let next = finishReload(player, tick);
  let accepted = 0;
  if (asked & ACTION_FIRE && tick >= player.fireReadyAt && (!gun || (next.ammo > 0 && next.reloadUntil === 0))) {
    accepted |= ACTION_FIRE;
    if (gun) next = { ...next, recoil: recoilAt(gun, player, tick), ammo: next.ammo - 1 };
    if (gun && next.ammo === 0) next = startReload(next, gun, tick);
    next = { ...next, fireReadyAt: tick + fireIntervalOf(player.weapon) };
  }
  if (asked & ACTION_DASH && tick >= player.dashReadyAt) {
    accepted |= ACTION_DASH;
    next = { ...startDash(next, input), dashReadyAt: tick + DASH_COOLDOWN_TICKS };
  }
  if (asked & ACTION_SHIELD && !gun && tick >= player.shieldReadyAt) {
    accepted |= ACTION_SHIELD;
    next = { ...next, shieldUntil: tick + SHIELD_TICKS, shieldReadyAt: tick + SHIELD_COOLDOWN_TICKS };
  }
  if (gun && asked & ACTION_RELOAD && next.ammo < gun.magazine && next.reloadUntil === 0) {
    accepted |= ACTION_RELOAD;
    next = startReload(next, gun, tick);
  }
  return [next, { accepted, onCooldown: asked & ~accepted, whileDead: 0 }];
}

/** The profile of a player's gun. Undefined for the laser. */
export function gunOf({ weapon }: Pick<PlayerState, "weapon">): GunProfile | undefined {
  return weapon === "laser" ? undefined : GUNS[weapon];
}

/** Ticks from one accepted shot to the next. */
export function fireIntervalOf(weapon: WeaponId): number {
  return weapon === "laser" ? FIRE_INTERVAL_TICKS : GUNS[weapon].fireIntervalTicks;
}

function startReload(player: PlayerState, gun: GunProfile, tick: number): PlayerState {
  return { ...player, reloadUntil: tick + gun.reloadTicks };
}

/** Fills the magazine once the reload is over. Otherwise the player is returned as is. */
export function finishReload(player: PlayerState, tick: number): PlayerState {
  const gun = gunOf(player);
  return gun && player.reloadUntil > 0 && tick >= player.reloadUntil ? { ...player, ammo: gun.magazine, reloadUntil: 0 } : player;
}

/** What recoil adds to the spread of a shot at `tick`, in radians. It wears off from the last shot on. */
export function recoilAt(gun: Pick<GunProfile, "recoil" | "maxRecoil" | "recoilRecovery" | "fireIntervalTicks">, player: Pick<PlayerState, "recoil" | "fireReadyAt">, tick: number): number {
  if (player.fireReadyAt === 0) return 0; // no shot yet
  const lastShotAt = player.fireReadyAt - gun.fireIntervalTicks;
  return Math.min(gun.maxRecoil, Math.max(0, player.recoil + gun.recoil - gun.recoilRecovery * (tick - lastShotAt)));
}

/** Whether the player's shield is up at `tick`. */
export function isShielded(player: Pick<PlayerState, "shieldUntil">, tick: number): boolean {
  return tick < player.shieldUntil;
}

/**
 * Applies damage to one player at `tick`. A shield blocks all of it. HP stops
 * at 0, which kills the player and ends their dash and reload. A dead or shielded player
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
  return { ...player, hp, alive: false, vx: 0, vy: 0, dashTicksLeft: 0, reloadUntil: 0 };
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
