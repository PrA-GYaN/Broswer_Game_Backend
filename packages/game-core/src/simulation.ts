import { resolveCollisions } from "./collision.js";
import { applyActions, finishReload, gunOf, hurtPlayer } from "./combat.js";
import { ARENA_HEIGHT, ARENA_WIDTH, MAX_HP, PLAYER_RADIUS, WEAPON_IDS, type WeaponId } from "./constants.js";
import { recordHit, withdraw } from "./match.js";
import { movePlayer, standStill } from "./move.js";
import { nextRandom } from "./rng.js";
import type { ActionResult, GameState, GunsState, MatchState, PlayerId, PlayerInput, PlayerState } from "./types.js";

/**
 * A new, empty arena. The seed is wrapped to a 32-bit integer (`seed | 0`), the
 * same wrap nextRandom applies, so a seed beyond the 32-bit range (or a
 * fraction) still gives one fixed sequence (R85-03).
 */
export function createState(seed: number): GameState {
  // Spread draws its own random numbers, so that the RNG above doesn't depend on who shoots.
  const spreadSeed = Math.imul(seed ^ 0x5b7e1e75, 0x01000193);
  return { tick: 0, rng: { seed: seed | 0 }, players: [], match: null, guns: { bullets: [], nextBulletId: 1, rng: { seed: spreadSeed } } };
}

/** A player at full HP, at rest, with every ability ready and a full magazine. */
export function createPlayer(id: PlayerId, x: number, y: number, weapon: WeaponId = "laser"): PlayerState {
  return {
    id,
    x,
    y,
    vx: 0,
    vy: 0,
    aim: 0,
    hp: MAX_HP,
    alive: true,
    fireReadyAt: 0,
    dashReadyAt: 0,
    shieldReadyAt: 0,
    shieldUntil: 0,
    dashTicksLeft: 0,
    dashX: 0,
    dashY: 0,
    weapon,
    ammo: gunOf({ weapon })?.magazine ?? 0,
    reloadUntil: 0,
    recoil: 0,
  };
}

/**
 * Adds a player at a spawn point drawn from the seeded RNG. Adding an id that
 * is already present returns the state unchanged. Spawning on top of someone
 * is fine: the next tick's collision pass separates them.
 */
export function addPlayer(state: GameState, id: PlayerId, weapon: WeaponId = "laser"): GameState {
  if (state.players.some((p) => p.id === id)) return state;
  const [rx, afterX] = nextRandom(state.rng);
  const [ry, rng] = nextRandom(afterX);
  const player = createPlayer(id, PLAYER_RADIUS + rx * (ARENA_WIDTH - 2 * PLAYER_RADIUS), PLAYER_RADIUS + ry * (ARENA_HEIGHT - 2 * PLAYER_RADIUS), weapon);
  // Plain code-unit order (never localeCompare, which depends on the machine's locale).
  const players = [...state.players, player].sort((a, b) => (a.id < b.id ? -1 : 1));
  return { ...state, rng, players };
}

/**
 * Removes a player. Removing an unknown id returns the state unchanged. During a
 * match it counts as their elimination, credited to nobody, and they keep their
 * place in the standings.
 */
export function removePlayer(state: GameState, id: PlayerId): GameState {
  if (!state.players.some((p) => p.id === id)) return state;
  return { ...state, players: state.players.filter((p) => p.id !== id), match: withdraw(state.match, id, state.tick) };
}

/** A new state, and what became of the actions of each player whose input was applied. */
export interface TickResult {
  readonly state: GameState;
  readonly actions: ReadonlyMap<PlayerId, ActionResult>;
}

/**
 * Advances one fixed tick (TICK_MS). Pure: returns a new state.
 *
 * Each player applies their input for this tick: first its actions, then its
 * movement, so a dash starts moving at once. A player with no input stands
 * still, even in the middle of a dash, and keeps their aim. Then collisions are
 * resolved and the RNG advances once, so the RNG state is a function of the
 * tick count and the joins alone.
 *
 * Actions are judged at the tick being produced (`state.tick + 1`), the same
 * tick advancePlayer sees afterwards. An accepted shot only starts the fire
 * interval here: the server decides what it hits (castLaser and damagePlayer, or
 * fireGun). It also moves the bullets (advanceBullets).
 */
export function step(state: GameState, inputs?: ReadonlyMap<PlayerId, PlayerInput>): GameState {
  return stepWithActions(state, inputs).state;
}

/** `step`, which also reports what became of each input's actions. */
export function stepWithActions(state: GameState, inputs?: ReadonlyMap<PlayerId, PlayerInput>): TickResult {
  const tick = state.tick + 1;
  const [, rng] = nextRandom(state.rng);
  const actions = new Map<PlayerId, ActionResult>();
  const players = moveAndCollide(state.players, (player) => {
    const input = inputs?.get(player.id);
    return input ? applyInput(player, input, tick, actions) : standStill(finishReload(player, tick));
  });
  return { state: { ...state, tick, rng, players }, actions };
}

/** Lets one tick pass in which nothing happens: nobody moves or is pushed, and the RNG stays. For a match that is over. */
export function idleTick(state: GameState): GameState {
  return { ...state, tick: state.tick + 1, players: state.players.map(standStill) };
}

/**
 * Applies one more input for a single player within the current tick, for a
 * player catching up after a network stall (SRS §7.2: up to 2 inputs per tick).
 * Pure: returns a new state.
 *
 * It is `step` for one player: the same actions, movement and collision pass.
 * Nobody else moves by themselves (they can still be pushed apart, as in
 * `step`), and the tick and the RNG don't advance, because no time passes. So
 * cooldowns started by the first input are still running for this one. An
 * unknown id returns the state unchanged.
 */
export function advancePlayer(state: GameState, id: PlayerId, input: PlayerInput): GameState {
  return advancePlayerWithActions(state, id, input).state;
}

/** `advancePlayer`, which also reports what became of the input's actions. */
export function advancePlayerWithActions(state: GameState, id: PlayerId, input: PlayerInput): TickResult {
  const actions = new Map<PlayerId, ActionResult>();
  if (!state.players.some((p) => p.id === id)) return { state, actions };
  const players = moveAndCollide(state.players, (player) => (player.id === id ? applyInput(player, input, state.tick, actions) : player));
  return { state: { ...state, players }, actions };
}

/**
 * Damages one player by the rules of hurtPlayer. Pure. An unknown, dead or
 * shielded player leaves the state unchanged. During a match, the attacker is
 * credited if this eliminates the target, even if they have died or left since.
 */
export function damagePlayer(state: GameState, id: PlayerId, damage: number, attackerId: PlayerId | null = null): GameState {
  const target = state.players.find((p) => p.id === id);
  if (!target) return state;
  const hurt = hurtPlayer(target, damage, state.tick);
  if (hurt === target) return state;
  return {
    ...state,
    players: state.players.map((p) => (p === target ? hurt : p)),
    match: recordHit(state.match, target, hurt, attackerId, state.tick),
  };
}

function applyInput(player: PlayerState, input: PlayerInput, tick: number, actions: Map<PlayerId, ActionResult>): PlayerState {
  const [ready, result] = applyActions(player, input, tick);
  actions.set(player.id, result);
  return movePlayer(ready, input);
}

/**
 * The one movement rule: move the players, then resolve collisions.
 *
 * A player who moved further than their own radius (a dash) goes in two halves
 * with a collision pass after each. In a single jump, two players dashing at
 * each other would swap places instead of colliding. Everyone else makes their
 * whole move in the first half, so without a dash there is just one pass.
 */
function moveAndCollide(players: readonly PlayerState[], move: (player: PlayerState) => PlayerState): PlayerState[] {
  const moved = players.map(move);
  if (!moved.some((to, i) => isLongMove(players[i]!, to))) return resolveCollisions(moved);

  const halves = moved.map((to, i) => {
    const from = players[i]!;
    return isLongMove(from, to) ? { x: (to.x - from.x) / 2, y: (to.y - from.y) / 2 } : { x: 0, y: 0 };
  });
  const shift = (list: readonly PlayerState[], sign: 1 | -1) => list.map((p, i) => ({ ...p, x: p.x + sign * halves[i]!.x, y: p.y + sign * halves[i]!.y }));
  return resolveCollisions(shift(resolveCollisions(shift(moved, -1)), 1));
}

function isLongMove(from: PlayerState, to: PlayerState): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return dx * dx + dy * dy > PLAYER_RADIUS * PLAYER_RADIUS;
}

/**
 * Stable hash of a state, used by the determinism test. It starts with the
 * tick and the RNG state (`tick:seed`, the Sprint 0 hash, unchanged for an
 * empty arena) and then adds an FNV-1a hash of every player's id and the exact
 * bits of their numbers (combat fields included), so a difference in the last bit
 * of a position changes it. A third part covers the match, if there is one, and a
 * last one the guns, if there are any: a game with lasers only hashes as before them.
 */
export function hashState(state: GameState): string {
  let hash = `${state.tick}:${state.rng.seed >>> 0}`;
  if (state.players.length > 0) {
    const players = new Fnv1a();
    for (const player of state.players) {
      players.text(player.id);
      players.numbers(hashedNumbers(player));
    }
    hash += `:${players.digest()}`;
  }
  if (state.match) hash += `:${hashMatch(state.match)}`;
  if (state.guns.nextBulletId > 1 || state.players.some(gunOf)) hash += `:${hashGuns(state.players, state.guns)}`;
  return hash;
}

function hashMatch({ startTick, zone, participants, pickups, respawns, nextPickupId, end }: MatchState): string {
  const hash = new Fnv1a();
  hash.numbers([startTick, zone.x, zone.y, zone.radius, nextPickupId, end?.tick ?? -1]);
  hash.text(end?.reason ?? "");
  // The lengths keep two different splits of the same values apart.
  hash.numbers([participants.length, pickups.length, respawns.length]);
  for (const p of participants) {
    hash.text(p.id);
    hash.numbers([p.eliminations, p.deaths, p.damageDealt, p.eliminatedAt ?? -1, p.lastHitAt]);
    hash.text(p.lastHitBy ?? "");
  }
  for (const { id, kind, x, y } of pickups) {
    hash.text(kind);
    hash.numbers([id, x, y]);
  }
  for (const { kind, at } of respawns) {
    hash.text(kind);
    hash.numbers([at]);
  }
  return hash.digest();
}

function hashGuns(players: readonly PlayerState[], { bullets, nextBulletId, rng }: GunsState): string {
  const hash = new Fnv1a();
  hash.numbers([rng.seed, nextBulletId, bullets.length]);
  for (const p of players) hash.numbers([WEAPON_IDS.indexOf(p.weapon), p.ammo, p.reloadUntil, p.recoil]);
  for (const b of bullets) {
    hash.text(b.shooterId);
    hash.numbers([b.id, WEAPON_IDS.indexOf(b.weapon), b.originX, b.originY, b.angle, b.dirX, b.dirY, b.firedAt, b.headStart, b.travelled, b.speed]);
  }
  return hash.digest();
}

class Fnv1a {
  // Little-endian on purpose, so the hash is the same on any CPU.
  readonly #view = new DataView(new ArrayBuffer(8));
  #hash = 0x811c9dc5;

  text(value: string): void {
    this.#view.setUint32(0, value.length, true);
    for (let i = 0; i < 4; i++) this.#byte(this.#view.getUint8(i));
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      this.#byte(code);
      this.#byte(code >>> 8);
    }
  }

  numbers(values: readonly number[]): void {
    for (const value of values) {
      this.#view.setFloat64(0, value, true);
      for (let i = 0; i < 8; i++) this.#byte(this.#view.getUint8(i));
    }
  }

  digest(): string {
    return (this.#hash >>> 0).toString(16).padStart(8, "0");
  }

  #byte(value: number): void {
    this.#hash = Math.imul(this.#hash ^ (value & 0xff), 0x01000193);
  }
}

function hashedNumbers(p: PlayerState): number[] {
  return [
    p.x,
    p.y,
    p.vx,
    p.vy,
    p.aim,
    p.hp,
    p.alive ? 1 : 0,
    p.fireReadyAt,
    p.dashReadyAt,
    p.shieldReadyAt,
    p.shieldUntil,
    p.dashTicksLeft,
    p.dashX,
    p.dashY,
  ];
}
