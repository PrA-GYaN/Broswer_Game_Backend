/**
 * Bullets (Sprint 7, ADR-012): how guns fire them, how they fly and whom they hit.
 * Pure functions; time is counted in ticks.
 *
 * Only the server fires and moves bullets for real. It tells clients when each one
 * starts and ends, and they draw it in between with bulletDistance.
 *
 * Within a tick a bullet and every player move in a straight line, at the same time.
 * The hit test solves for the moment they touch, so nothing is ever skipped, however
 * fast the two are. It uses only + - * / and Math.sqrt, which every engine rounds the
 * same way; Math.cos and Math.sin give the direction once, when the shot is fired.
 */
import { isShielded } from "./combat.js";
import { ARENA_HEIGHT, ARENA_WIDTH, GUNS, MAX_HEAD_START_TICKS, PLAYER_RADIUS, type GunProfile } from "./constants.js";
import { nextRandom } from "./rng.js";
import { damagePlayer } from "./simulation.js";
import type { Bullet, BulletEnd, GameState, PlayerId, PlayerState } from "./types.js";

/** A new state, and the bullets that ended on the way to it, in the order it happened. */
export interface BulletsResult {
  readonly state: GameState;
  readonly ended: readonly BulletEnd[];
}

export interface ShotResult extends BulletsResult {
  /** The new bullets, as they were fired. Some may be in `ended` already. */
  readonly fired: readonly Bullet[];
}

type Place = { readonly x: number; readonly y: number };

/**
 * Fires a player's gun: call it once for each accepted FIRE, after `step`, which has
 * already taken the round from the magazine. A dead or unknown player, or one with a
 * laser, fires nothing.
 *
 * The bullets start at the shooter and first fly `headStart` ticks at once, at most
 * MAX_HEAD_START_TICKS, past the players as they stand now. That path is tested like
 * any other, so nobody on it is skipped. From the next tick on, advanceBullets moves them.
 */
export function fireGun(state: GameState, shooterId: PlayerId, aim: number, headStart = 0): ShotResult {
  const shooter = state.players.find((p) => p.id === shooterId);
  if (!shooter?.alive || shooter.weapon === "laser") return { state, fired: [], ended: [] };
  const gun = GUNS[shooter.weapon];
  const ticks = Math.min(MAX_HEAD_START_TICKS, Math.max(0, Math.floor(headStart)));
  const spread = gun.spread + shooter.recoil;

  let { rng } = state.guns;
  const fired: Bullet[] = [];
  for (let i = 0; i < gun.pellets; i++) {
    const [roll, next] = nextRandom(rng);
    rng = next;
    const angle = aim + (2 * roll - 1) * spread;
    fired.push({
      id: state.guns.nextBulletId + i,
      shooterId,
      weapon: shooter.weapon,
      originX: shooter.x,
      originY: shooter.y,
      angle,
      dirX: Math.cos(angle),
      dirY: Math.sin(angle),
      firedAt: state.tick,
      headStart: ticks,
      travelled: 0,
      speed: gun.speed,
    });
  }

  let next: GameState = { ...state, guns: { ...state.guns, rng, nextBulletId: state.guns.nextBulletId + gun.pellets } };
  const ended: BulletEnd[] = [];
  let flying: readonly Bullet[] = fired;
  for (let i = 0; i < ticks; i++) {
    const moved = fly(next, flying, next.players);
    next = moved.state;
    flying = moved.flying;
    ended.push(...moved.ended);
  }
  return { state: { ...next, guns: { ...next.guns, bullets: [...next.guns.bullets, ...flying] } }, fired, ended };
}

/**
 * Moves every bullet by one tick, oldest first, and applies the damage of those that
 * hit. Call it once per tick, after the players have moved and before fireGun. `before`
 * is where the players were at the end of the last tick; someone missing there counts as
 * having stood still.
 */
export function advanceBullets(state: GameState, before: ReadonlyArray<Place & { readonly id: PlayerId }>): BulletsResult {
  if (state.guns.bullets.length === 0) return { state, ended: [] };
  const { state: next, flying, ended } = fly(state, state.guns.bullets, before);
  return { state: { ...next, guns: { ...next.guns, bullets: flying } }, ended };
}

/** Removes every bullet, because the match is over. */
export function clearBullets(state: GameState): BulletsResult {
  const ended = state.guns.bullets.map((b): BulletEnd => ({ id: b.id, tick: state.tick, reason: "match_end", ...pointOf(b, b.travelled), targetId: null }));
  return ended.length === 0 ? { state, ended } : { state: { ...state, guns: { ...state.guns, bullets: [] } }, ended };
}

/**
 * How far a bullet of this gun has flown after `ticks` ticks, for drawing it: at
 * `serverTick` it is `bulletDistance(gun, serverTick - firedAt + headStart)` from its
 * origin. Parts of a tick count too.
 */
export function bulletDistance(gun: GunProfile, ticks: number): number {
  let { speed } = gun;
  let distance = 0;
  for (let left = ticks; left > 0 && distance < gun.range; left--) {
    distance += speed * Math.min(1, left);
    speed *= 1 - gun.drag;
  }
  return Math.min(gun.range, distance);
}

/** One tick of flight for these bullets, one after the other. */
function fly(before: GameState, bullets: readonly Bullet[], from: ReadonlyArray<Place & { readonly id: PlayerId }>): BulletsResult & { flying: Bullet[] } {
  let state = before;
  const { tick } = state;
  const starts = new Map(from.map((p) => [p.id, p]));
  const flying: Bullet[] = [];
  const ended: BulletEnd[] = [];
  for (const bullet of bullets) {
    const gun = GUNS[bullet.weapon];
    const toWall = distanceToWall(bullet);
    const limit = Math.min(gun.range, toWall);
    // The part of the tick the bullet is still there for.
    const lasts = Math.min(1, (limit - bullet.travelled) / bullet.speed);

    let target: PlayerState | undefined;
    let at = Infinity;
    for (const player of state.players) {
      if (!player.alive || player.id === bullet.shooterId) continue;
      const moment = momentOfHit(bullet, starts.get(player.id) ?? player, player);
      if (moment <= lasts && moment < at) {
        target = player;
        at = moment;
      }
    }

    if (target) {
      const travelled = bullet.travelled + at * bullet.speed;
      state = damagePlayer(state, target.id, travelled < gun.closeRange ? gun.closeDamage : gun.damage, bullet.shooterId);
      ended.push({ id: bullet.id, tick, reason: isShielded(target, tick) ? "blocked" : "hit", ...pointOf(bullet, travelled), targetId: target.id });
    } else if (bullet.travelled + bullet.speed >= limit) {
      ended.push({ id: bullet.id, tick, reason: toWall < gun.range ? "wall" : "range", ...pointOf(bullet, limit), targetId: null });
    } else {
      flying.push({ ...bullet, travelled: bullet.travelled + bullet.speed, speed: bullet.speed * (1 - gun.drag) });
    }
  }
  return { state, flying, ended };
}

function pointOf({ originX, originY, dirX, dirY }: Bullet, travelled: number): Place {
  return { x: originX + dirX * travelled, y: originY + dirY * travelled };
}

/** How far from its origin a bullet leaves the arena. */
function distanceToWall({ originX, originY, dirX, dirY }: Bullet): number {
  const along = (origin: number, dir: number, size: number) => (dir > 0 ? (size - origin) / dir : dir < 0 ? -origin / dir : Infinity);
  return Math.min(along(originX, dirX, ARENA_WIDTH), along(originY, dirY, ARENA_HEIGHT));
}

/**
 * When in this tick a bullet first touches a player who moves from `from` to `to`: 0 is
 * the start of the tick and 1 its end. Infinity if the two never meet, and possibly
 * beyond 1 if only later.
 */
function momentOfHit(bullet: Bullet, from: Place, to: Place): number {
  const { x, y } = pointOf(bullet, bullet.travelled);
  // Seen from the player: where the bullet is, and how it moves.
  const rx = x - from.x;
  const ry = y - from.y;
  const outside = rx * rx + ry * ry - PLAYER_RADIUS * PLAYER_RADIUS;
  if (outside <= 0) return 0;
  const vx = bullet.dirX * bullet.speed - (to.x - from.x);
  const vy = bullet.dirY * bullet.speed - (to.y - from.y);
  const closing = -(rx * vx + ry * vy);
  if (closing <= 0) return Infinity;
  const speedSquared = vx * vx + vy * vy;
  const root = closing * closing - speedSquared * outside;
  return root < 0 ? Infinity : (closing - Math.sqrt(root)) / speedSquared;
}
