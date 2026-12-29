/**
 * The 3D mode's simulation (Sprint 8, ADR-013): the counterpart of ../simulation.ts, which
 * it leaves alone. Pure functions that return a new state.
 *
 * One tick on the server: stepWithActions3d, advancePlayerWithActions3d for second inputs,
 * advanceGuns3d, shoot3d for every accepted FIRE, updateMatch3d, checkMatchEnd.
 *
 * There are guns only. A laser, a shield and a dash don't exist here, and their action
 * bits are ignored.
 */
import { ACTION_FIRE, ACTION_RELOAD, MAX_HEAD_START_TICKS, MAX_HP, WEAPON_IDS, type GunId } from "../constants.js";
import { recoilAt } from "../combat.js";
import { Fnv1a } from "../fnv1a.js";
import { recordHit, withdraw } from "../match.js";
import { nextRandom } from "../rng.js";
import type { ActionResult, PlayerId } from "../types.js";
import { hasFallenOut, moveBody, restBody, separateBodies, spawnBody, standsOnGround } from "./body.js";
import { advanceBullets3d, fireGun3d } from "./bullets.js";
import { GUNS_3D, MAX_AIR_DEBT } from "./constants.js";
import { loseHp3d } from "./match.js";
import type { World3d } from "./trace.js";
import type { Bullet3d, BulletEnd3d, GameState3d, PlayerInput3d, PlayerState3d, Vec3 } from "./types.js";

type Inputs = ReadonlyMap<PlayerId, PlayerInput3d>;

/** A new, empty arena. The seed is wrapped to a 32-bit integer. */
export function createState3d(seed: number): GameState3d {
  // The spread has its own random numbers, so that pickups don't depend on who shoots.
  const spreadSeed = Math.imul(seed ^ 0x5b7e1e75, 0x01000193);
  return { tick: 0, rng: { seed: seed | 0 }, players: [], match: null, guns: { bullets: [], nextBulletId: 1, rng: { seed: spreadSeed } } };
}

/**
 * Adds a player with full health and a full magazine: the first one at a random spawn
 * point, and everyone else as far from the others as possible. An id that is already
 * there returns the state unchanged.
 */
export function addPlayer3d(world: World3d, state: GameState3d, id: PlayerId, weapon: GunId): GameState3d {
  if (state.players.some((p) => p.id === id)) return state;
  const [roll, rng] = nextRandom(state.rng);
  const { spawns } = world.map;
  let spawn = Math.floor(roll * spawns.length);
  if (state.players.length > 0) {
    const room = spawns.map((s) => Math.min(...state.players.map((p) => (p.x - s.x) ** 2 + (p.y - s.y) ** 2 + (p.z - s.z) ** 2)));
    spawn = room.indexOf(Math.max(...room));
  }
  const player: PlayerState3d = { ...spawnBody(world, id, spawn), hp: MAX_HP, alive: true, weapon, ammo: GUNS_3D[weapon].magazine, reloadUntil: 0, recoil: 0, fireReadyAt: 0, airDebt: 0 };
  return { ...state, rng, players: [...state.players, player].sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

/** Removes a player. During a match that is their elimination, credited to nobody. */
export function removePlayer3d(state: GameState3d, id: PlayerId): GameState3d {
  if (!state.players.some((p) => p.id === id)) return state;
  return { ...state, players: state.players.filter((p) => p.id !== id), match: withdraw(state.match, id, state.tick) };
}

export interface TickResult3d {
  readonly state: GameState3d;
  /** What became of the FIRE and RELOAD actions of each player whose input was applied. */
  readonly actions: ReadonlyMap<PlayerId, ActionResult>;
}

/** Advances one fixed tick: everyone acts, moves by their input, and is pushed out of the others. */
export function stepWithActions3d(world: World3d, state: GameState3d, inputs?: Inputs): TickResult3d {
  const tick = state.tick + 1;
  const [, rng] = nextRandom(state.rng);
  const actions = new Map<PlayerId, ActionResult>();
  const moved = state.players.map((player) => {
    const input = inputs?.get(player.id);
    return input ? applyInput(world, player, input, tick, actions) : withoutInput(world, finishReload(player, tick));
  });
  return { state: { ...state, tick, rng, players: separate(world, moved) }, actions };
}

/**
 * Applies one more input of one player within the current tick, for somebody who catches up
 * after a stall. No time passes for the others. An unknown id returns the state unchanged.
 */
export function advancePlayerWithActions3d(world: World3d, state: GameState3d, id: PlayerId, input: PlayerInput3d): TickResult3d {
  const actions = new Map<PlayerId, ActionResult>();
  if (!state.players.some((p) => p.id === id)) return { state, actions };
  const moved = state.players.map((p) => (p.id === id ? { ...applyInput(world, p, input, state.tick, actions), airDebt: Math.max(0, p.airDebt - 1) } : p));
  return { state: { ...state, players: separate(world, moved) }, actions };
}

/** Lets one tick pass in which nothing happens, for a match that is over. */
export function idleTick3d(state: GameState3d): GameState3d {
  return { ...state, tick: state.tick + 1, players: state.players.map((p) => ({ ...p, vx: 0, vz: 0 })) };
}

function applyInput(world: World3d, before: PlayerState3d, input: PlayerInput3d, tick: number, actions: Map<PlayerId, ActionResult>): PlayerState3d {
  const [player, result] = useGun(before, input.actions, tick);
  actions.set(player.id, result);
  if (!player.alive) return withoutInput(world, player);
  const moved = { ...player, ...moveBody(world, player, input) };
  return moved.grounded ? { ...moved, airDebt: 0 } : moved;
}

/** Nobody hangs in the air for long. The dead fall at once, until they are out of the map. */
function withoutInput(world: World3d, player: PlayerState3d): PlayerState3d {
  if (!player.alive && hasFallenOut(world, player)) return player;
  if (player.alive && player.airDebt < MAX_AIR_DEBT && !standsOnGround(world, player)) return { ...player, airDebt: player.airDebt + 1 };
  return restBody(world, player);
}

/** Players who overlap are pushed apart. The dead are in nobody's way. */
function separate(world: World3d, players: readonly PlayerState3d[]): PlayerState3d[] {
  const living = separateBodies(world, players.filter((p) => p.alive));
  let next = 0;
  return players.map((p) => (p.alive ? living[next++]! : p));
}

/** Classic's rules for guns (applyActions in ../combat.ts), without dash and shield. */
function useGun(before: PlayerState3d, asked: number, tick: number): [PlayerState3d, ActionResult] {
  const actions = asked & (ACTION_FIRE | ACTION_RELOAD);
  if (!before.alive) return [before, { accepted: 0, onCooldown: 0, whileDead: actions }];
  const gun = GUNS_3D[before.weapon];
  let player = finishReload(before, tick);
  let accepted = 0;
  if (actions & ACTION_FIRE && tick >= player.fireReadyAt && player.ammo > 0 && player.reloadUntil === 0) {
    accepted |= ACTION_FIRE;
    const ammo = player.ammo - 1;
    player = { ...player, recoil: recoilAt(gun, player, tick), ammo, fireReadyAt: tick + gun.fireIntervalTicks, reloadUntil: ammo === 0 ? tick + gun.reloadTicks : 0 };
  }
  if (actions & ACTION_RELOAD && player.ammo < gun.magazine && player.reloadUntil === 0) {
    accepted |= ACTION_RELOAD;
    player = { ...player, reloadUntil: tick + gun.reloadTicks };
  }
  return [player, { accepted, onCooldown: actions & ~accepted, whileDead: 0 }];
}

function finishReload(player: PlayerState3d, tick: number): PlayerState3d {
  return player.reloadUntil > 0 && tick >= player.reloadUntil ? { ...player, ammo: GUNS_3D[player.weapon].magazine, reloadUntil: 0 } : player;
}

/** Takes HP from a living player, and credits the attacker during a match. */
export function damagePlayer3d(state: GameState3d, id: PlayerId, damage: number, attackerId: PlayerId | null = null): GameState3d {
  const target = state.players.find((p) => p.id === id);
  if (!target?.alive) return state;
  const hurt = loseHp3d(target, damage);
  return { ...state, players: state.players.map((p) => (p === target ? hurt : p)), match: recordHit(state.match, target, hurt, attackerId, state.tick) };
}

export interface BulletsResult3d {
  readonly state: GameState3d;
  /** The bullets that ended, in the order it happened. */
  readonly ended: readonly BulletEnd3d[];
}

/** Moves the bullets in flight by one tick and applies their damage. `before` is where the players were at the end of the last tick. */
export function advanceGuns3d(world: World3d, state: GameState3d, before: ReadonlyArray<Vec3 & { readonly id: PlayerId }>): BulletsResult3d {
  const { state: next, flying, ended } = fly(world, state, state.guns.bullets, before);
  return { state: { ...next, guns: { ...next.guns, bullets: flying } }, ended };
}

/**
 * Fires a player's gun along `aim`, or where they look now: once for each accepted FIRE. As in Classic, the
 * bullets first fly `headStart` ticks at once, at most MAX_HEAD_START_TICKS, past the
 * players as they stand now. `fired` has them as they left the gun.
 */
export function shoot3d(world: World3d, state: GameState3d, shooterId: PlayerId, headStart = 0, aim?: { readonly yaw: number; readonly pitch: number }): BulletsResult3d & { readonly fired: readonly Bullet3d[] } {
  const shooter = state.players.find((p) => p.id === shooterId);
  if (!shooter?.alive) return { state, fired: [], ended: [] };
  const { fired, rng } = fireGun3d({ ...shooter, ...(aim && { yaw: aim.yaw, pitch: aim.pitch }) }, shooter.weapon, shooter.recoil, state.guns.rng, state.guns.nextBulletId);
  let next: GameState3d = { ...state, guns: { ...state.guns, rng, nextBulletId: state.guns.nextBulletId + fired.length } };
  let flying = fired;
  const ended: BulletEnd3d[] = [];
  for (let i = 0; i < Math.min(MAX_HEAD_START_TICKS, headStart); i++) {
    const moved = fly(world, next, flying, next.players);
    next = moved.state;
    flying = moved.flying;
    ended.push(...moved.ended);
  }
  return { state: { ...next, guns: { ...next.guns, bullets: [...next.guns.bullets, ...flying] } }, fired, ended };
}

/** One tick of flight, one bullet after the other: a player killed by one doesn't stop the next. */
function fly(world: World3d, before: GameState3d, bullets: readonly Bullet3d[], from: ReadonlyArray<Vec3 & { readonly id: PlayerId }>): BulletsResult3d & { flying: Bullet3d[] } {
  let state = before;
  let living = state.players.filter((p) => p.alive);
  const flying: Bullet3d[] = [];
  const ended: BulletEnd3d[] = [];
  for (const bullet of bullets) {
    const moved = advanceBullets3d(world, [bullet], living, from);
    flying.push(...moved.flying);
    for (const end of moved.ended) {
      ended.push(end);
      if (end.targetId === null) continue;
      state = damagePlayer3d(state, end.targetId, end.damage, end.shooterId);
      living = state.players.filter((p) => p.alive);
    }
  }
  return { state, flying, ended };
}

/** Removes every bullet, because the match is over. */
export function clearBullets3d(state: GameState3d): { readonly state: GameState3d; readonly removed: readonly Bullet3d[] } {
  return { state: { ...state, guns: { ...state.guns, bullets: [] } }, removed: state.guns.bullets };
}

/** Stable hash of a state, for the determinism test: a difference in the last bit of any number changes it. */
export function hashState3d({ tick, rng, players, match, guns }: GameState3d): string {
  const hash = new Fnv1a();
  hash.numbers([players.length, guns.rng.seed, guns.nextBulletId, guns.bullets.length]);
  for (const p of players) {
    hash.text(p.id);
    hash.numbers([p.x, p.y, p.z, p.vx, p.vy, p.vz, p.yaw, p.pitch, p.grounded ? 1 : 0, p.hp, p.alive ? 1 : 0]);
    hash.numbers([WEAPON_IDS.indexOf(p.weapon), p.ammo, p.reloadUntil, p.recoil, p.fireReadyAt, p.airDebt]);
  }
  for (const b of guns.bullets) {
    hash.text(b.shooterId);
    hash.numbers([b.id, WEAPON_IDS.indexOf(b.weapon), b.x, b.y, b.z, b.vx, b.vy, b.vz, b.travelled]);
  }
  if (match) {
    hash.numbers([match.startTick, match.zone.x, match.zone.z, match.zone.radius, match.nextPickupId, match.end?.tick ?? -1]);
    hash.text(match.end?.reason ?? "");
    hash.numbers([match.participants.length, match.pickups.length, match.respawns.length]);
    for (const p of match.participants) {
      hash.text(p.id);
      hash.numbers([p.eliminations, p.deaths, p.damageDealt, p.eliminatedAt ?? -1, p.lastHitAt]);
      hash.text(p.lastHitBy ?? "");
    }
    for (const { id, kind, x, y, z } of match.pickups) {
      hash.text(kind);
      hash.numbers([id, x, y, z]);
    }
    for (const { kind, at } of match.respawns) {
      hash.text(kind);
      hash.numbers([at]);
    }
  }
  return `${tick}:${rng.seed >>> 0}:${hash.digest()}`;
}
