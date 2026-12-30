/**
 * The 3D mode's simulation (Sprint 8, ADR-013): the counterpart of ../simulation.ts, which
 * it leaves alone. Pure functions that return a new state.
 *
 * One tick on the server: stepWithActions3d, advancePlayerWithActions3d for second inputs,
 * shoot3d for every accepted FIRE, updateMatch3d, checkMatchEnd.
 *
 * There are guns only. A laser, a shield and a dash don't exist here, and their action
 * bits are ignored.
 */
import { ACTION_FIRE, ACTION_RELOAD, MAX_HP, PLAYER_SPEED, WEAPON_IDS, type GunId } from "../constants.js";
import { recoilAt } from "../combat.js";
import { Fnv1a } from "../fnv1a.js";
import { recordHit, withdraw } from "../match.js";
import { nextRandom } from "../rng.js";
import type { ActionResult, PlayerId } from "../types.js";
import { hasFallenOut, moveBody, restBody, separateBodies, spawnBody, standsOnGround } from "./body.js";
import { ACTION_SCOPE, ACTION_USE, GUNS_3D, MAX_AIR_DEBT, SETTLE_PER_TICK } from "./constants.js";
import { useDoor, type DoorState } from "./doors.js";
import { loseHp3d } from "./match.js";
import { eyeOf, firePellet, pelletsOf, type Target3d } from "./shots.js";
import { worldWithDoors, type World3d } from "./trace.js";
import type { GameState3d, PlayerInput3d, PlayerState3d, Shot3d, ShotEnd3d } from "./types.js";

type Inputs = ReadonlyMap<PlayerId, PlayerInput3d>;

/** A new, empty arena. The seed is wrapped to a 32-bit integer. */
export function createState3d(seed: number): GameState3d {
  // The spread has its own random numbers, so that pickups don't depend on who shoots.
  const spreadSeed = Math.imul(seed ^ 0x5b7e1e75, 0x01000193);
  return { tick: 0, rng: { seed: seed | 0 }, players: [], match: null, doors: [], shots: { nextId: 1, rng: { seed: spreadSeed } } };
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
  const player: PlayerState3d = { ...spawnBody(world, id, spawn), hp: MAX_HP, alive: true, weapon, ammo: GUNS_3D[weapon].magazine, reloadUntil: 0, recoil: 0, fireReadyAt: 0, unrest: 0, scopedSince: 0, airDebt: 0 };
  return { ...state, rng, players: [...state.players, player].sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

/** Removes a player. During a match that is their elimination, credited to nobody. */
export function removePlayer3d(state: GameState3d, id: PlayerId): GameState3d {
  if (!state.players.some((p) => p.id === id)) return state;
  return { ...state, players: state.players.filter((p) => p.id !== id), match: withdraw(state.match, id, state.tick) };
}

export interface TickResult3d {
  readonly state: GameState3d;
  /** What became of the FIRE, RELOAD and USE actions of each player whose input was applied. */
  readonly actions: ReadonlyMap<PlayerId, ActionResult>;
}

/** Advances one fixed tick: everyone acts, moves by their input, and is pushed out of the others. */
export function stepWithActions3d(map: World3d, state: GameState3d, inputs?: Inputs): TickResult3d {
  const world = worldWithDoors(map, state.doors);
  const tick = state.tick + 1;
  const [, rng] = nextRandom(state.rng);
  const actions = new Map<PlayerId, ActionResult>();
  const moved = state.players.map((player) => {
    const input = inputs?.get(player.id);
    return input ? applyInput(world, player, input, tick, actions) : withoutInput(world, finishReload(player, tick));
  });
  const next = { ...state, tick, rng, players: separate(world, moved) };
  return { state: inputs ? useDoors(map, next, inputs, actions) : next, actions };
}

/**
 * Applies one more input of one player within the current tick, for somebody who catches up
 * after a stall. No time passes for the others. An unknown id returns the state unchanged.
 */
export function advancePlayerWithActions3d(map: World3d, state: GameState3d, id: PlayerId, input: PlayerInput3d): TickResult3d {
  const world = worldWithDoors(map, state.doors);
  const actions = new Map<PlayerId, ActionResult>();
  if (!state.players.some((p) => p.id === id)) return { state, actions };
  const moved = state.players.map((p) => (p.id === id ? { ...applyInput(world, p, input, state.tick, actions), airDebt: Math.max(0, p.airDebt - 1) } : p));
  return { state: useDoors(map, { ...state, players: separate(world, moved) }, new Map([[id, input]]), actions), actions };
}

/** After everybody has moved, those who asked for it use the switch they stand at, in id order. */
function useDoors(map: World3d, state: GameState3d, inputs: Inputs, actions: Map<PlayerId, ActionResult>): GameState3d {
  let { doors } = state;
  for (const player of state.players) {
    const asked = (inputs.get(player.id)?.actions ?? 0) & ACTION_USE;
    if (!asked || !player.alive) continue;
    const used: readonly DoorState[] | null = useDoor(map, doors, player, state.players, state.tick);
    const result = actions.get(player.id)!;
    actions.set(player.id, used ? { ...result, accepted: result.accepted | asked } : { ...result, onCooldown: result.onCooldown | asked });
    doors = used ?? doors;
  }
  return doors === state.doors ? state : { ...state, doors };
}

/** Lets one tick pass in which nothing happens, for a match that is over. */
export function idleTick3d(state: GameState3d): GameState3d {
  return { ...state, tick: state.tick + 1, players: state.players.map((p) => ({ ...p, vx: 0, vz: 0 })) };
}

function applyInput(world: World3d, before: PlayerState3d, input: PlayerInput3d, tick: number, actions: Map<PlayerId, ActionResult>): PlayerState3d {
  const [used, result] = useGun(before, input.actions, tick);
  actions.set(used.id, result);
  if (!used.alive) return withoutInput(world, used);
  // With what the gun was before this input: the last shot of a magazine goes through the scope too.
  const { scope } = GUNS_3D[before.weapon];
  const scoped = scope !== undefined && (input.actions & ACTION_SCOPE) !== 0 && finishReload(before, tick).reloadUntil === 0;
  const player = { ...used, scopedSince: scoped ? used.scopedSince || tick : 0 };
  const moved = settle({ ...player, ...moveBody(world, player, input, scoped ? scope.speed : 1) });
  return moved.grounded ? { ...moved, airDebt: 0 } : moved;
}

/** Nobody hangs in the air for long. The dead fall at once, until they are out of the map. */
function withoutInput(world: World3d, player: PlayerState3d): PlayerState3d {
  if (!player.alive && hasFallenOut(world, player)) return player;
  if (player.alive && player.airDebt < MAX_AIR_DEBT && !standsOnGround(world, player)) return { ...player, airDebt: player.airDebt + 1 };
  return settle(restBody(world, player));
}

/** Stopping takes a moment to steady the gun, so that nobody can stop for a single tick to shoot. */
function settle(player: PlayerState3d): PlayerState3d {
  const pace = player.grounded ? Math.min(1, Math.sqrt(player.vx * player.vx + player.vz * player.vz) / PLAYER_SPEED) : 1;
  return { ...player, unrest: Math.max(pace, player.unrest - SETTLE_PER_TICK, 0) };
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
  if (!before.alive) return [before, { accepted: 0, onCooldown: 0, whileDead: asked & (ACTION_FIRE | ACTION_RELOAD | ACTION_USE) }];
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

/** Where the others and the doors were when the shooter saw them (LAG-07). */
export interface Seen3d {
  readonly players: readonly Target3d[];
  readonly doors: readonly DoorState[];
}

/**
 * Fires a player's gun along `aim`, or where they look now: once for each accepted FIRE.
 * The pellets hit at once, one after the other: a player killed by one doesn't stop the
 * next. They are judged against `seen`, but the damage goes to the players as they are now,
 * and only those who are alive now can be hit. No shot from a shooter who is dead or gone.
 */
export function shoot3d(world: World3d, state: GameState3d, shooterId: PlayerId, aim?: { readonly yaw: number; readonly pitch: number }, seen: Seen3d = state): { readonly state: GameState3d; readonly shot: Shot3d | null } {
  const shooter = state.players.find((p) => p.id === shooterId);
  if (!shooter?.alive) return { state, shot: null };
  const { pellets, rng } = pelletsOf({ ...shooter, ...(aim && { yaw: aim.yaw, pitch: aim.pitch }) }, state.tick, state.shots.rng);
  const { forPoints } = worldWithDoors(world, seen.doors);
  const from = eyeOf(shooter);
  let next: GameState3d = { ...state, shots: { nextId: state.shots.nextId + 1, rng } };
  const ends = pellets.map((direction): ShotEnd3d => {
    const targets = seen.players.filter(({ id }) => id !== shooterId && next.players.some((p) => p.id === id && p.alive));
    const end = firePellet(forPoints, shooter.weapon, from, direction, targets);
    if (end.targetId !== null) next = damagePlayer3d(next, end.targetId, end.damage, shooterId);
    return end;
  });
  return { state: next, shot: { id: state.shots.nextId, shooterId, weapon: shooter.weapon, from, ends } };
}

/** Stable hash of a state, for the determinism test: a difference in the last bit of any number changes it. */
export function hashState3d({ tick, rng, players, match, doors, shots }: GameState3d): string {
  const hash = new Fnv1a();
  hash.numbers([players.length, shots.rng.seed, shots.nextId, doors.length]);
  for (const { open, changedAt } of doors) hash.numbers([open ? 1 : 0, changedAt]);
  for (const p of players) {
    hash.text(p.id);
    hash.numbers([p.x, p.y, p.z, p.vx, p.vy, p.vz, p.yaw, p.pitch, p.grounded ? 1 : 0, p.hp, p.alive ? 1 : 0]);
    hash.numbers([WEAPON_IDS.indexOf(p.weapon), p.ammo, p.reloadUntil, p.recoil, p.fireReadyAt, p.unrest, p.scopedSince, p.airDebt]);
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
