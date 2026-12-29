import type { GunId, WeaponId } from "./constants.js";
import type { RngState } from "./rng.js";

/** A player's id. The game server uses the Colyseus session id. */
export type PlayerId = string;

/** Movement direction from WASD (or a stick): each axis in [-1, 1], y grows downwards. */
export interface MoveVector {
  readonly x: number;
  readonly y: number;
}

/**
 * What a player asks for during one tick. The protocol's InputMsg carries the
 * same fields (plus seq and viewTick), so a validated InputMsg can be passed
 * as is. There is no position here: only the simulation moves players.
 */
export interface PlayerInput {
  readonly move: MoveVector;
  /** Aim angle in radians, in [-π, π]. */
  readonly aim: number;
  /** Ability bitmask: ACTION_FIRE, ACTION_DASH, ACTION_SHIELD, ACTION_RELOAD. Other bits are ignored. */
  readonly actions: number;
}

export interface PlayerState {
  readonly id: PlayerId;
  readonly x: number;
  readonly y: number;
  /** Velocity in units per tick. */
  readonly vx: number;
  readonly vy: number;
  readonly aim: number;
  /** From MAX_HP down to 0. */
  readonly hp: number;
  /** False once HP has reached 0. A dead player can't move or act, but is still in the way. */
  readonly alive: boolean;
  /** First tick at which the next shot, dash and shield are accepted. */
  readonly fireReadyAt: number;
  readonly dashReadyAt: number;
  readonly shieldReadyAt: number;
  /** The shield blocks damage on every tick before this one (see isShielded). */
  readonly shieldUntil: number;
  /** Inputs left in the current dash, and its direction (a unit vector). 0 when not dashing. */
  readonly dashTicksLeft: number;
  readonly dashX: number;
  readonly dashY: number;
  /** Picked before the match and never changed. */
  readonly weapon: WeaponId;
  /** Shots left in the magazine. Always 0 for the laser, which needs none. */
  readonly ammo: number;
  /** The tick from which the magazine is full again. 0 when not reloading. */
  readonly reloadUntil: number;
  /** What recoil added to the spread of the last shot, in radians (see recoilAt). */
  readonly recoil: number;
}

/** What became of the actions in one input: three bitmasks that never overlap. */
export interface ActionResult {
  readonly accepted: number;
  /**
   * Refused because it wasn't ready: the fire interval, a cooldown or a reload was still
   * running, the magazine was full (RELOAD), or the weapon has no such thing (SHIELD with a gun).
   */
  readonly onCooldown: number;
  /** Refused because the player is dead. */
  readonly whileDead: number;
}

/** A circle a shot can hit: a player's position, now or at an earlier tick. */
export interface Hitbox {
  readonly id: PlayerId;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

/** A bullet in flight. It is at `origin + direction * travelled`. */
export interface Bullet {
  /** Unique within the game, and higher for a later one. */
  readonly id: number;
  /** Who fired it. They may be dead or gone by now, and are still credited. */
  readonly shooterId: PlayerId;
  readonly weapon: GunId;
  /** Where the shooter was. */
  readonly originX: number;
  readonly originY: number;
  /** Direction in radians, spread included, and the same as a unit vector. */
  readonly angle: number;
  readonly dirX: number;
  readonly dirY: number;
  /** The tick it was fired in, and how many ticks of flight it was given then. */
  readonly firedAt: number;
  readonly headStart: number;
  /** Units flown so far, and units it will fly in the next tick. */
  readonly travelled: number;
  readonly speed: number;
}

/** `hit`: took HP. `blocked`: hit a shield. `range`, `wall`: hit nobody. `match_end`: the match was over first. */
export type BulletEndReason = "hit" | "blocked" | "range" | "wall" | "match_end";

/** The end of a bullet, and where it was then. */
export interface BulletEnd {
  readonly id: number;
  readonly tick: number;
  readonly reason: BulletEndReason;
  readonly x: number;
  readonly y: number;
  /** Who it hit, if anybody. */
  readonly targetId: PlayerId | null;
}

/** Everything about guns that belongs to no single player. */
export interface GunsState {
  /** Oldest first. */
  readonly bullets: readonly Bullet[];
  readonly nextBulletId: number;
  /** For the spread only, so that a shot changes nothing else that is random. */
  readonly rng: RngState;
}

export interface GameState {
  readonly tick: number;
  readonly rng: RngState;
  /** Sorted by id, so every pass over the players runs in the same order. */
  readonly players: readonly PlayerState[];
  /** Null until startMatch. Without a match there is no zone, no pickup and no score. */
  readonly match: MatchState | null;
  readonly guns: GunsState;
}

/** The safe zone: a circle. */
export interface Zone {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

export type PickupKind = "health" | "cooldown_reset";

export interface Pickup {
  /** Unique within the match. */
  readonly id: number;
  readonly kind: PickupKind;
  readonly x: number;
  readonly y: number;
}

/** One player who was there when the match started. Kept to the end, whether or not they stay. */
export interface Participant {
  readonly id: PlayerId;
  readonly eliminations: number;
  /** 1 once they are out, whether they died or left. There is no respawn. */
  readonly deaths: number;
  /** HP they took from others: only what was really lost, not what a shield blocked or a hit had left over. */
  readonly damageDealt: number;
  /** The tick they died or left in. Null while they are still in the running. */
  readonly eliminatedAt: number | null;
  /** The last player whose damage they took, and when. */
  readonly lastHitBy: PlayerId | null;
  readonly lastHitAt: number;
}

/** `elimination`: at most one player was left. `time`: MATCH_TICKS passed. `abandoned`: see abandonMatch. */
export type MatchEndReason = "elimination" | "time" | "abandoned";

export interface MatchState {
  /** The match's time is counted from here: the first tick played is startTick + 1. */
  readonly startTick: number;
  readonly zone: Zone;
  /** Sorted by id. */
  readonly participants: readonly Participant[];
  /** Sorted by id, oldest first. */
  readonly pickups: readonly Pickup[];
  /** Collected pickups that will be replaced, soonest first. */
  readonly respawns: ReadonlyArray<{ readonly kind: PickupKind; readonly at: number }>;
  readonly nextPickupId: number;
  /** Null while the match is running. Nothing about the match changes after it is set. */
  readonly end: { readonly tick: number; readonly reason: MatchEndReason } | null;
}

/** One participant's result. */
export interface Standing {
  readonly id: PlayerId;
  readonly eliminations: number;
  readonly score: number;
  readonly deaths: number;
  readonly damageDealt: number;
  /** 1 is the best. Equal players share a placement. 0 until the match is over. */
  readonly placement: number;
}
