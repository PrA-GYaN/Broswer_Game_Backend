/**
 * Finds the first solid on a straight path (ADR-013). Everything that moves in the 3D
 * mode goes through here, so nothing is ever skipped, however fast it is.
 *
 * A solid is the space behind a set of planes. For a player, the planes are first moved
 * outwards by the size of the body, a box along the axes, and the player is then a point.
 * For boxes and ramps that is exact, not an approximation. It uses only + - * / and
 * Math.sqrt, which every engine rounds the same way.
 */
import { PLAYER_HEIGHT, PLAYER_RADIUS } from "./constants.js";
import type { Map3d, MapSolid } from "./map.js";
import type { Vec3 } from "./types.js";

/** Where `x * nx + y * ny + z * nz` is below `offset`, a point is behind this plane. The normal points out of the solid. */
interface Plane {
  readonly normal: Vec3;
  readonly offset: number;
}

interface Solid {
  readonly min: Vec3;
  readonly max: Vec3;
  readonly planes: readonly Plane[];
}

/** A map prepared for tracing. Make it once per map. */
export interface World3d {
  readonly map: Map3d;
  /** The solids as a point meets them, such as a bullet. */
  readonly forPoints: readonly Solid[];
  /** The same as a player's feet meet them. */
  readonly forBodies: readonly Solid[];
}

export interface Hit {
  /** The part of the path before the hit, from 0 to 1. */
  readonly at: number;
  /** Points away from what was hit. */
  readonly normal: Vec3;
}

/** Players stop this far from a solid, so that rounding never puts them inside. A power of 2, which is exact. */
export const BODY_MARGIN = 1 / 32;

export function createWorld3d(map: Map3d): World3d {
  const forPoints = map.solids.map(solidOf);
  return { map, forPoints, forBodies: forPoints.map(grownByBody) };
}

/** The first solid on the way from `from` to `from + path`, or null. The hit is `margin` before the solid. */
export function trace(solids: readonly Solid[], from: Vec3, path: Vec3, margin: number): Hit | null {
  const low = { x: Math.min(from.x, from.x + path.x) - margin, y: Math.min(from.y, from.y + path.y) - margin, z: Math.min(from.z, from.z + path.z) - margin };
  const high = { x: Math.max(from.x, from.x + path.x) + margin, y: Math.max(from.y, from.y + path.y) + margin, z: Math.max(from.z, from.z + path.z) + margin };
  let first: Hit | null = null;
  for (const solid of solids) {
    const { min, max } = solid;
    // Most solids are nowhere near the path.
    if (high.x < min.x || low.x > max.x || high.z < min.z || low.z > max.z || high.y < min.y || low.y > max.y) continue;
    const hit = traceSolid(solid, from, path, margin);
    if (hit && (!first || hit.at < first.at)) first = hit;
  }
  return first;
}

/** The path is inside the solid from the last plane it goes in through to the first one it goes out through. */
function traceSolid(solid: Solid, from: Vec3, path: Vec3, margin: number): Hit | null {
  let enter = 0;
  let leave = 1;
  let through: Vec3 | null = null;
  let depth = -Infinity;
  let nearest = solid.planes[0]!.normal;
  for (const { normal, offset } of solid.planes) {
    const start = dot(normal, from) - offset;
    const end = start + dot(normal, path);
    if (start > 0) {
      // In front of this plane all the way, or not getting closer. Half the margin leaves room for rounding.
      if (end >= margin / 2 || end >= start) return null;
      const at = Math.max(0, (start - margin) / (start - end));
      if (at >= enter) {
        enter = at;
        through = normal;
      }
    } else {
      if (end > 0) leave = Math.min(leave, start / (start - end));
      if (start > depth) {
        depth = start;
        nearest = normal;
      }
    }
  }
  // Already inside, which only a bad map can cause: the way out through the nearest side is free.
  if (!through) return dot(nearest, path) < 0 ? { at: 0, normal: nearest } : null;
  return enter < leave ? { at: enter, normal: through } : null;
}

export function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function solidOf(solid: MapSolid): Solid {
  const { min, max } = solid;
  const planes: Plane[] = [
    { normal: { x: 1, y: 0, z: 0 }, offset: max.x },
    { normal: { x: -1, y: 0, z: 0 }, offset: -min.x },
    { normal: { x: 0, y: 1, z: 0 }, offset: max.y },
    { normal: { x: 0, y: -1, z: 0 }, offset: -min.y },
    { normal: { x: 0, y: 0, z: 1 }, offset: max.z },
    { normal: { x: 0, y: 0, z: -1 }, offset: -min.z },
  ];
  if (solid.kind === "ramp") {
    const alongX = solid.rises === "+x" || solid.rises === "-x";
    const up = solid.rises === "+x" || solid.rises === "+z" ? 1 : -1;
    const slope = (max.y - min.y) / (alongX ? max.x - min.x : max.z - min.z);
    const length = Math.sqrt(1 + slope * slope);
    const back = (-up * slope) / length;
    const normal = { x: alongX ? back : 0, y: 1 / length, z: alongX ? 0 : back };
    // The slope ends at the top edge, on the side it rises towards.
    planes.push({ normal, offset: dot(normal, { x: up > 0 ? max.x : min.x, y: max.y, z: up > 0 ? max.z : min.z }) });
  }
  return { min, max, planes };
}

function grownByBody({ min, max, planes }: Solid): Solid {
  const [r, h] = [PLAYER_RADIUS, PLAYER_HEIGHT];
  return {
    min: { x: min.x - r, y: min.y - h, z: min.z - r },
    max: { x: max.x + r, y: max.y, z: max.z + r },
    planes: planes.map(({ normal, offset }) => ({ normal, offset: offset + (Math.abs(normal.x) + Math.abs(normal.z)) * r + Math.max(0, -normal.y) * h })),
  };
}
