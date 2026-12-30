import type { GunId } from "../constants.js";
import type { RngState } from "../rng.js";
import type { MatchState, PickupKind, PlayerId } from "../types.js";
import type { DoorState } from "./doors.js";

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

export type BodyPart = "head" | "body" | "legs";

/** Where one pellet of a shot ended, and what it did. */
export interface ShotEnd3d extends Vec3 {
  /** `none`: it left the map. */
  readonly hit: "player" | "solid" | "none";
  /** Where it went into thin wood on the way, if it did. */
  readonly through: Vec3 | null;
  readonly targetId: PlayerId | null;
  readonly part: BodyPart | null;
  /** HP it takes from the target. */
  readonly damage: number;
}

/** A shot. It is over in the tick it is fired. */
export interface Shot3d {
  /** Unique within the game, and higher for a later one. */
  readonly id: number;
  readonly shooterId: PlayerId;
  readonly weapon: GunId;
  /** The shooter's eye. */
  readonly from: Vec3;
  /** One for each pellet. */
  readonly ends: readonly ShotEnd3d[];
}

/** A player of the 3D mode. Health, ammo, reload and recoil mean the same as in Classic's PlayerState. */
export interface PlayerState3d extends Body {
  /** From MAX_HP down to 0. */
  readonly hp: number;
  /** False once HP has reached 0. A dead player can't act, falls to the ground and is in nobody's way. */
  readonly alive: boolean;
  readonly weapon: GunId;
  readonly ammo: number;
  readonly reloadUntil: number;
  readonly recoil: number;
  /** First tick at which the next shot is accepted. */
  readonly fireReadyAt: number;
  /** How unsteady they hold the gun: 1 when running at full speed or in the air, and 0 when standing still for a moment. */
  readonly unrest: number;
  /** The tick since which they look through the scope, or 0. */
  readonly scopedSince: number;
  /** Ticks they have hung in the air because no input came, and not made up for yet (see MAX_AIR_DEBT). */
  readonly airDebt: number;
}

/** The safe zone: a circle on the ground, and everything above it. */
export interface Zone3d {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
}

/** Where a player's feet would be if they stood on it. */
export interface Pickup3d extends Vec3 {
  /** Unique within the match. */
  readonly id: number;
  readonly kind: PickupKind;
}

export interface MatchState3d extends Omit<MatchState, "zone" | "pickups"> {
  readonly zone: Zone3d;
  readonly pickups: readonly Pickup3d[];
}

export interface GameState3d {
  readonly tick: number;
  readonly rng: RngState;
  /** Sorted by id, so every pass over the players runs in the same order. */
  readonly players: readonly PlayerState3d[];
  /** Null until startMatch3d. */
  readonly match: MatchState3d | null;
  /** In the order of the map's list. */
  readonly doors: readonly DoorState[];
  readonly shots: {
    readonly nextId: number;
    /** For the spread only. */
    readonly rng: RngState;
  };
}
