/** Weapons and bullets (GAME-11 to GAME-14, PRO-07, S7). The rules and numbers are in game-core. */
import { z } from "zod";
import { uint32 } from "./inputMsg.js";

/** What a player can pick before a match. The same ids as game-core's. */
export const WEAPONS = ["laser", "pistol", "smg", "shotgun", "sniper"] as const;
export const weaponSchema = z.enum(WEAPONS);
export type Weapon = z.infer<typeof weaponSchema>;
/** For a join that names no weapon. */
export const DEFAULT_WEAPON: Weapon = "laser";

/** Colyseus message type of BulletStart[] (server to client): the bullets fired in one tick. */
export const BULLET_START_MESSAGE = "bullet_start";
/** Colyseus message type of BulletEnd[] (server to client): the bullets that ended in one tick. */
export const BULLET_END_MESSAGE = "bullet_end";

const finite = () => z.number().refine(Number.isFinite, "must be finite");

/**
 * A new bullet. No positions follow: until its BulletEnd arrives it is at
 * `bulletDistance(GUNS[weapon], serverTick - tick + headStart)` (game-core) from
 * (x, y), in the direction `angle`.
 *
 * After a reconnection the server sends the bullets in flight once more, with the same
 * ids. Whatever the client still drew from before has to go: it may have missed the end.
 */
export const bulletStartSchema = z.strictObject({
  /** Unique within the room. */
  id: uint32(),
  /** Key in ArenaState.players and .scores. */
  shooterId: z.string(),
  weapon: weaponSchema.exclude(["laser"]),
  /** Where the shooter was. */
  x: finite(),
  y: finite(),
  /** Radians, spread included. It can be a little beyond ±π. */
  angle: finite(),
  /** The serverTick it was fired in, and how many ticks of flight it was given then for the shooter's delay. */
  tick: uint32(),
  headStart: z.number().int().min(0).max(3),
});
export type BulletStart = z.infer<typeof bulletStartSchema>;
export const bulletStartMsgSchema = z.array(bulletStartSchema).min(1);

export const bulletEndSchema = z.strictObject({
  id: uint32(),
  /** The serverTick it ended in. It can be that of its start. */
  tick: uint32(),
  /** `hit`: took HP. `blocked`: hit a shield. `range`, `wall`: hit nobody. `match_end`: the match was over first. */
  reason: z.enum(["hit", "blocked", "range", "wall", "match_end"]),
  /** Where it ended. */
  x: finite(),
  y: finite(),
  /** Who was hit. Null for nobody. */
  targetId: z.string().nullable(),
});
export type BulletEnd = z.infer<typeof bulletEndSchema>;
export const bulletEndMsgSchema = z.array(bulletEndSchema).min(1);
