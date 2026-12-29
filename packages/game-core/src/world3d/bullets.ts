/**
 * Bullets in 3D. They work as in Classic (../bullets.ts, ADR-012), and also drop with
 * gravity and stop at everything solid. Pure functions; time is counted in ticks.
 *
 * Within a tick a bullet and every player move in a straight line, at the same time, and
 * the whole path is tested: against the map, and against each player's body, which is an
 * upright capsule. Whatever comes first stops the bullet.
 */
import type { GunId } from "../constants.js";
import { nextRandom, type RngState } from "../rng.js";
import type { PlayerId } from "../types.js";
import { BULLET_GRAVITY, EYE_HEIGHT, GUNS_3D, PLAYER_HEIGHT, PLAYER_RADIUS } from "./constants.js";
import { trace, type World3d } from "./trace.js";
import type { Body, Bullet3d, BulletEnd3d, Vec3 } from "./types.js";

type Placed = Vec3 & { readonly id: PlayerId };

/**
 * The bullets of one shot, from the shooter's eye along their aim. `recoil` is added to the
 * gun's own spread, and `firstId` is the id of the first bullet. From the next tick on,
 * advanceBullets3d moves them.
 */
export function fireGun3d(shooter: Body, weapon: GunId, recoil: number, rng: RngState, firstId: number): { readonly fired: Bullet3d[]; readonly rng: RngState } {
  const gun = GUNS_3D[weapon];
  const spread = gun.spread + recoil;
  const fired: Bullet3d[] = [];
  let next = rng;
  const off = () => {
    const [roll, after] = nextRandom(next);
    next = after;
    return (2 * roll - 1) * spread;
  };
  for (let i = 0; i < gun.pellets; i++) {
    const yaw = shooter.yaw + off();
    const pitch = shooter.pitch + off();
    const level = Math.cos(pitch) * gun.speed;
    fired.push({
      id: firstId + i,
      shooterId: shooter.id,
      weapon,
      x: shooter.x,
      y: shooter.y + EYE_HEIGHT,
      z: shooter.z,
      vx: Math.cos(yaw) * level,
      vy: Math.sin(pitch) * gun.speed,
      vz: Math.sin(yaw) * level,
      travelled: 0,
    });
  }
  return { fired, rng: next };
}

/**
 * Moves every bullet by one tick. `players` are those who can be hit, after they have
 * moved, and `before` is where they were at the end of the last tick; someone missing
 * there counts as having stood still. The caller applies the damage.
 */
export function advanceBullets3d(
  world: World3d,
  bullets: readonly Bullet3d[],
  players: readonly Placed[],
  before: readonly Placed[],
): { readonly flying: Bullet3d[]; readonly ended: BulletEnd3d[] } {
  const starts = new Map(before.map((p) => [p.id, p]));
  const flying: Bullet3d[] = [];
  const ended: BulletEnd3d[] = [];
  for (const bullet of bullets) {
    const { id, shooterId, x, y, z, vx, vy, vz, travelled } = bullet;
    const gun = GUNS_3D[bullet.weapon];
    const path = { x: vx, y: vy, z: vz };
    const length = Math.sqrt(vx * vx + vy * vy + vz * vz);
    // The part of the tick it is still there for.
    const lasts = Math.min(1, (gun.range - travelled) / length);
    const wall = trace(world.forPoints, bullet, path, 0);
    const wallAt = wall && wall.at <= lasts ? wall.at : Infinity;

    let target: Placed | undefined;
    let at = wallAt;
    for (const player of players) {
      if (player.id === shooterId) continue;
      const moment = momentOfHit(bullet, path, starts.get(player.id) ?? player, player);
      if (moment <= lasts && moment < at) {
        target = player;
        at = moment;
      }
    }

    const end = (reason: BulletEnd3d["reason"], part: number, damage = 0) =>
      ended.push({ id, shooterId, reason, x: x + vx * part, y: y + vy * part, z: z + vz * part, targetId: target?.id ?? null, damage });
    if (target) end("hit", at, travelled + at * length < gun.closeRange ? gun.closeDamage : gun.damage);
    else if (wallAt !== Infinity) end("wall", wallAt);
    else if (travelled + length >= gun.range) end("range", lasts);
    else {
      const keeps = 1 - gun.drag;
      flying.push({ ...bullet, x: x + vx, y: y + vy, z: z + vz, vx: vx * keeps, vy: vy * keeps - BULLET_GRAVITY, vz: vz * keeps, travelled: travelled + length });
    }
  }
  return { flying, ended };
}

/** When in this tick a bullet first touches a player who moves from `from` to `to`: 0 is its start and 1 its end. Infinity for never. */
function momentOfHit(bullet: Vec3, path: Vec3, from: Vec3, to: Vec3): number {
  // Seen from the player's feet: where the bullet is, and how it moves.
  const at = { x: bullet.x - from.x, y: bullet.y - from.y, z: bullet.z - from.z };
  const v = { x: path.x - (to.x - from.x), y: path.y - (to.y - from.y), z: path.z - (to.z - from.z) };
  // First against an endless upright cylinder.
  const moment = momentOfTouch(at.x * at.x + at.z * at.z, at.x * v.x + at.z * v.z, v.x * v.x + v.z * v.z);
  if (moment === Infinity) return Infinity;
  const [bottom, top] = [PLAYER_RADIUS, PLAYER_HEIGHT - PLAYER_RADIUS];
  const height = at.y + v.y * moment;
  if (height >= bottom && height <= top) return moment;
  // It goes in above or below the straight part, so it can only touch the round end there.
  const y = at.y - (height < bottom ? bottom : top);
  return momentOfTouch(at.x * at.x + y * y + at.z * at.z, at.x * v.x + y * v.y + at.z * v.z, v.x * v.x + v.y * v.y + v.z * v.z);
}

/** When a moving point comes within PLAYER_RADIUS of the origin, from |position|², position · velocity and |velocity|². */
function momentOfTouch(distanceSquared: number, away: number, speedSquared: number): number {
  const outside = distanceSquared - PLAYER_RADIUS * PLAYER_RADIUS;
  if (outside <= 0) return 0;
  if (away >= 0) return Infinity;
  const root = away * away - speedSquared * outside;
  return root < 0 ? Infinity : (-away - Math.sqrt(root)) / speedSquared;
}

/**
 * Where a bullet is `ticks` ticks after a moment at which it was at `from` and about to fly
 * `v` in the next tick, for drawing it. Parts of a tick count too. The map and its range are
 * not looked at: a bullet flies until its end is known.
 */
export function bulletAt3d(weapon: GunId, from: Vec3, v: { readonly vx: number; readonly vy: number; readonly vz: number }, ticks: number): Vec3 {
  const keeps = 1 - GUNS_3D[weapon].drag;
  let { x, y, z } = from;
  let { vx, vy, vz } = v;
  for (let left = ticks; left > 0; left--) {
    const part = Math.min(1, left);
    x += vx * part;
    y += vy * part;
    z += vz * part;
    vx *= keeps;
    vy = vy * keeps - BULLET_GRAVITY;
    vz *= keeps;
  }
  return { x, y, z };
}
