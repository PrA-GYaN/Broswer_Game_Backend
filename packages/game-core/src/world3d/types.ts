import type { GunId } from "../constants.js";
import type { PlayerId } from "../types.js";

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** What a player asks for during one tick. There is no position here: only the simulation moves players. */
export interface PlayerInput3d {
  /** Direction on the ground, in the map's axes and not relative to the view: each axis in [-1, 1]. */
  readonly move: { readonly x: number; readonly z: number };
  /** Left-right aim in radians, in [-π, π]: 0 is +x, and it grows towards +z. */
  readonly yaw: number;
  /** Up-down aim in radians, in [-MAX_PITCH, MAX_PITCH]: 0 is level, and up is positive. */
  readonly pitch: number;
  readonly actions: number;
}

/** What moves through the world: a player without health, weapon or score. */
export interface Body extends Vec3 {
  readonly id: PlayerId;
  /** How far the last tick moved them along the ground, and their speed up or down (0 on the ground). */
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly grounded: boolean;
}

export interface Bullet3d extends Vec3 {
  /** Unique within the game, and higher for a later one. */
  readonly id: number;
  readonly shooterId: PlayerId;
  readonly weapon: GunId;
  /** How far it flies in the next tick. */
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  /** Length of its path so far. */
  readonly travelled: number;
}

/** The end of a bullet, and where it was then. */
export interface BulletEnd3d extends Vec3 {
  readonly id: number;
  readonly shooterId: PlayerId;
  readonly reason: "hit" | "wall" | "range";
  /** Who it hit, if anybody, and the HP that takes. */
  readonly targetId: PlayerId | null;
  readonly damage: number;
}
