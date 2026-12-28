import { resolveCollisions } from "./collision.js";
import { applyActions, hurtPlayer } from "./combat.js";
import { ARENA_HEIGHT, ARENA_WIDTH, MAX_HP, PLAYER_RADIUS } from "./constants.js";
import { movePlayer, standStill } from "./move.js";
import { nextRandom } from "./rng.js";
import type { ActionResult, GameState, PlayerId, PlayerInput, PlayerState } from "./types.js";

/**
 * A new, empty arena. The seed is wrapped to a 32-bit integer (`seed | 0`), the
 * same wrap nextRandom applies, so a seed beyond the 32-bit range (or a
 * fraction) still gives one fixed sequence (R85-03).
 */
export function createState(seed: number): GameState {
  return { tick: 0, rng: { seed: seed | 0 }, players: [] };
}

/** A player at full HP, at rest, with every ability ready. */
export function createPlayer(id: PlayerId, x: number, y: number): PlayerState {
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
  };
}

/**
 * Adds a player at a spawn point drawn from the seeded RNG. Adding an id that
 * is already present returns the state unchanged. Spawning on top of someone
 * is fine: the next tick's collision pass separates them.
 */
export function addPlayer(state: GameState, id: PlayerId): GameState {
  if (state.players.some((p) => p.id === id)) return state;
  const [rx, afterX] = nextRandom(state.rng);
  const [ry, rng] = nextRandom(afterX);
  const player = createPlayer(id, PLAYER_RADIUS + rx * (ARENA_WIDTH - 2 * PLAYER_RADIUS), PLAYER_RADIUS + ry * (ARENA_HEIGHT - 2 * PLAYER_RADIUS));
  // Plain code-unit order (never localeCompare, which depends on the machine's locale).
  const players = [...state.players, player].sort((a, b) => (a.id < b.id ? -1 : 1));
  return { ...state, rng, players };
}

/** Removes a player. Removing an unknown id returns the state unchanged. */
export function removePlayer(state: GameState, id: PlayerId): GameState {
  if (!state.players.some((p) => p.id === id)) return state;
  return { ...state, players: state.players.filter((p) => p.id !== id) };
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
 * interval here: the server decides what it hits (castLaser, damagePlayer).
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
    return input ? applyInput(player, input, tick, actions) : standStill(player);
  });
  return { state: { tick, rng, players }, actions };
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

/** Damages one player by the rules of hurtPlayer. Pure. An unknown, dead or shielded player leaves the state unchanged. */
export function damagePlayer(state: GameState, id: PlayerId, damage: number): GameState {
  const target = state.players.find((p) => p.id === id);
  if (!target) return state;
  const hurt = hurtPlayer(target, damage, state.tick);
  return hurt === target ? state : { ...state, players: state.players.map((p) => (p === target ? hurt : p)) };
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
 * bits of their numbers (combat fields included), so a difference in the last bit of a position changes it.
 */
export function hashState(state: GameState): string {
  const head = `${state.tick}:${state.rng.seed >>> 0}`;
  if (state.players.length === 0) return head;
  return `${head}:${hashPlayers(state.players)}`;
}

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function hashPlayers(players: readonly PlayerState[]): string {
  // Little-endian on purpose, so the hash is the same on any CPU.
  const view = new DataView(new ArrayBuffer(8));
  let hash = FNV_OFFSET;
  const byte = (value: number) => {
    hash = Math.imul(hash ^ (value & 0xff), FNV_PRIME);
  };
  for (const player of players) {
    view.setUint32(0, player.id.length, true);
    for (let i = 0; i < 4; i++) byte(view.getUint8(i));
    for (let i = 0; i < player.id.length; i++) {
      const code = player.id.charCodeAt(i);
      byte(code);
      byte(code >>> 8);
    }
    for (const value of hashedNumbers(player)) {
      view.setFloat64(0, value, true);
      for (let i = 0; i < 8; i++) byte(view.getUint8(i));
    }
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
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
