/**
 * Shots in 3D (S10-T06 to S10-T08, S10-T10, ADR-014). A shot is over in the tick it is fired:
 * each pellet goes in a straight line across the whole map to the first player or solid.
 * Pure functions.
 *
 * What a hit takes depends on the gun, the distance and the part of the body. Thin wood lets
 * a pellet through once, with part of its damage.
 */
import type { GunId } from "../constants.js";
import { nextRandom, type RngState } from "../rng.js";
import type { PlayerId } from "../types.js";
import { BODY_TOP, EYE_HEIGHT, GUNS_3D, HEAD_HEIGHT, HEAD_RADIUS, LEGS_TOP, MAX_PIERCED, PIERCED_DAMAGE, PLAYER_RADIUS, SHOT_LENGTH, SWAY_PATTERN } from "./constants.js";
import { trace, type Solids } from "./trace.js";
import type { BodyPart, PlayerState3d, ShotEnd3d, Vec3 } from "./types.js";

/** Somebody who can be hit, and where their feet are. */
export type Target3d = Vec3 & { readonly id: PlayerId };

/** HP one pellet takes at this distance. A whole number, and at least 1. */
export function damageAt(weapon: GunId, distance: number, part: BodyPart = "body", pierced = false): number {
  const { damage, headFactor, legFactor } = GUNS_3D[weapon];
  const step = damage.find(({ upTo }) => distance <= upTo)!;
  const factor = part === "head" ? headFactor : part === "legs" ? legFactor : 1;
  return Math.max(1, Math.round(step.damage * factor * (pierced ? PIERCED_DAMAGE : 1)));
}

/** How far a burst has moved the gun off the aim, for a shot with this much recoil. Always the same way, so it can be learnt. */
export function recoilOffset3d(weapon: GunId, recoil: number): { readonly yaw: number; readonly pitch: number } {
  const { climb, climbShots, sway } = GUNS_3D[weapon];
  const from = Math.floor(recoil);
  const [a, b] = [SWAY_PATTERN[from % SWAY_PATTERN.length]!, SWAY_PATTERN[(from + 1) % SWAY_PATTERN.length]!];
  return { yaw: sway * (a + (b - a) * (recoil - from)), pitch: climb * Math.min(climbShots, recoil) };
}

type Shooter = Pick<PlayerState3d, "weapon" | "recoil" | "unrest" | "grounded" | "scopedSince">;

/** Whether the sniper's scope has been up for long enough to count. */
export function isScoped({ weapon, scopedSince }: Pick<PlayerState3d, "weapon" | "scopedSince">, tick: number): boolean {
  const { scope } = GUNS_3D[weapon];
  return scope !== undefined && scopedSince > 0 && tick - scopedSince >= scope.ticks;
}

/** Largest angle between the aim, moved by the recoil, and a pellet. Smallest standing still. */
export function spreadOf(shooter: Shooter, tick: number): number {
  const { spread, runSpread, airSpread, recoilSpread, scope } = GUNS_3D[shooter.weapon];
  return (isScoped(shooter, tick) ? scope!.spread : spread) + runSpread * shooter.unrest + (shooter.grounded ? 0 : airSpread) + recoilSpread * shooter.recoil;
}

/** The directions of the pellets of one shot, each of length 1. */
export function pelletsOf(shooter: Shooter & { readonly yaw: number; readonly pitch: number }, tick: number, rng: RngState): { readonly pellets: Vec3[]; readonly rng: RngState } {
  const spread = spreadOf(shooter, tick);
  const recoil = recoilOffset3d(shooter.weapon, shooter.recoil);
  const pellets: Vec3[] = [];
  let next = rng;
  const off = () => {
    const [roll, after] = nextRandom(next);
    next = after;
    return (2 * roll - 1) * spread;
  };
  for (let i = 0; i < GUNS_3D[shooter.weapon].pellets; i++) {
    const yaw = shooter.yaw + recoil.yaw + off();
    const pitch = shooter.pitch + recoil.pitch + off();
    const level = Math.cos(pitch);
    pellets.push({ x: Math.cos(yaw) * level, y: Math.sin(pitch), z: Math.sin(yaw) * level });
  }
  return { pellets, rng: next };
}

/** Where a pellet leaves the gun: the shooter's eye. */
export function eyeOf({ x, y, z }: Vec3): Vec3 {
  return { x, y: y + EYE_HEIGHT, z };
}

/** The end of one pellet. `targets` are those who can be hit, where they are judged to be. */
export function firePellet(solids: Solids, weapon: GunId, from: Vec3, direction: Vec3, targets: readonly Target3d[]): ShotEnd3d {
  const at = (distance: number): Vec3 => ({ x: from.x + direction.x * distance, y: from.y + direction.y * distance, z: from.z + direction.z * distance });
  const path = { x: direction.x * SHOT_LENGTH, y: direction.y * SHOT_LENGTH, z: direction.z * SHOT_LENGTH };
  let wall = trace(solids, from, path, 0);
  let reach = wall ? wall.at * SHOT_LENGTH : SHOT_LENGTH;
  let hit = nearest(from, direction, targets, 0, reach);
  let through: Vec3 | null = null;
  if (!hit && wall?.material === "wood" && (wall.leaves - wall.at) * SHOT_LENGTH <= MAX_PIERCED) {
    through = at(reach);
    // On from just behind the wood.
    const start = wall.leaves * SHOT_LENGTH + 0.01;
    wall = trace(solids, at(start), path, 0);
    reach = wall ? start + wall.at * SHOT_LENGTH : SHOT_LENGTH;
    hit = nearest(from, direction, targets, start, reach);
  }
  if (hit) return { ...at(hit.distance), hit: "player", through, targetId: hit.id, part: hit.part, damage: damageAt(weapon, hit.distance, hit.part, through !== null) };
  return { ...at(reach), hit: wall ? "solid" : "none", through, targetId: null, part: null, damage: 0 };
}

interface Touch {
  readonly distance: number;
  readonly part: BodyPart;
}

function nearest(from: Vec3, direction: Vec3, targets: readonly Target3d[], start: number, reach: number): (Touch & { readonly id: PlayerId }) | undefined {
  let first: (Touch & { readonly id: PlayerId }) | undefined;
  for (const target of targets) {
    const touch = touchOf({ x: from.x - target.x, y: from.y - target.y, z: from.z - target.z }, direction, start);
    if (touch && touch.distance < reach && (!first || touch.distance < first.distance)) first = { ...touch, id: target.id };
  }
  return first;
}

/** Where a ray first touches a body whose feet are at the origin: the head is a ball, and all below it an upright cylinder. */
function touchOf(from: Vec3, direction: Vec3, start: number): Touch | undefined {
  const head = ballAt({ x: from.x, y: from.y - HEAD_HEIGHT, z: from.z }, direction, start);
  const trunk = cylinderAt(from, direction, start);
  if (head !== undefined && (trunk === undefined || head < trunk)) return { distance: head, part: "head" };
  if (trunk === undefined) return undefined;
  return { distance: trunk, part: from.y + direction.y * trunk < LEGS_TOP ? "legs" : "body" };
}

function ballAt(from: Vec3, d: Vec3, start: number): number | undefined {
  const along = from.x * d.x + from.y * d.y + from.z * d.z;
  const root = along * along - (from.x * from.x + from.y * from.y + from.z * from.z - HEAD_RADIUS * HEAD_RADIUS);
  if (root < 0) return undefined;
  return entry(-along - Math.sqrt(root), -along + Math.sqrt(root), start);
}

function cylinderAt(from: Vec3, d: Vec3, start: number): number | undefined {
  let [enter, leave] = [-Infinity, Infinity];
  const flat = d.x * d.x + d.z * d.z;
  const outside = from.x * from.x + from.z * from.z - PLAYER_RADIUS * PLAYER_RADIUS;
  if (flat > 0) {
    const along = from.x * d.x + from.z * d.z;
    const root = along * along - flat * outside;
    if (root < 0) return undefined;
    [enter, leave] = [(-along - Math.sqrt(root)) / flat, (-along + Math.sqrt(root)) / flat];
  } else if (outside > 0) return undefined;
  if (d.y !== 0) {
    const [bottom, top] = [-from.y / d.y, (BODY_TOP - from.y) / d.y];
    enter = Math.max(enter, Math.min(bottom, top));
    leave = Math.min(leave, Math.max(bottom, top));
  } else if (from.y < 0 || from.y > BODY_TOP) return undefined;
  return enter <= leave ? entry(enter, leave, start) : undefined;
}

/** Somebody the ray starts inside of is touched at once. */
function entry(enter: number, leave: number, start: number): number | undefined {
  return leave < start ? undefined : Math.max(start, enter);
}
