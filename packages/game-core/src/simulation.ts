import { resolveCollisions } from "./collision.js";
import { ARENA_HEIGHT, ARENA_WIDTH, PLAYER_RADIUS } from "./constants.js";
import { movePlayer } from "./move.js";
import { nextRandom } from "./rng.js";
import type { GameState, PlayerId, PlayerInput, PlayerState } from "./types.js";

/**
 * A new, empty arena. The seed is wrapped to a 32-bit integer (`seed | 0`), the
 * same wrap nextRandom applies, so a seed beyond the 32-bit range (or a
 * fraction) still gives one fixed sequence (R85-03).
 */
export function createState(seed: number): GameState {
  return { tick: 0, rng: { seed: seed | 0 }, players: [] };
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
  const player: PlayerState = {
    id,
    x: PLAYER_RADIUS + rx * (ARENA_WIDTH - 2 * PLAYER_RADIUS),
    y: PLAYER_RADIUS + ry * (ARENA_HEIGHT - 2 * PLAYER_RADIUS),
    vx: 0,
    vy: 0,
    aim: 0,
  };
  // Plain code-unit order (never localeCompare, which depends on the machine's locale).
  const players = [...state.players, player].sort((a, b) => (a.id < b.id ? -1 : 1));
  return { ...state, rng, players };
}

/** Removes a player. Removing an unknown id returns the state unchanged. */
export function removePlayer(state: GameState, id: PlayerId): GameState {
  if (!state.players.some((p) => p.id === id)) return state;
  return { ...state, players: state.players.filter((p) => p.id !== id) };
}

/**
 * Advances one fixed tick (TICK_MS). Pure: returns a new state.
 *
 * Each player applies their input for this tick; a player with no input stands
 * still and keeps their aim. Then collisions are resolved and the RNG advances
 * once, so the RNG state is a function of the tick count and the joins alone.
 */
export function step(state: GameState, inputs?: ReadonlyMap<PlayerId, PlayerInput>): GameState {
  const [, rng] = nextRandom(state.rng);
  const moved = state.players.map((player) => movePlayer(player, inputs?.get(player.id) ?? idle(player)));
  return { tick: state.tick + 1, rng, players: resolveCollisions(moved) };
}

function idle(player: PlayerState): PlayerInput {
  return { move: { x: 0, y: 0 }, aim: player.aim, actions: 0 };
}

/**
 * Stable hash of a state, used by the determinism test. It starts with the
 * tick and the RNG state (`tick:seed`, the Sprint 0 hash, unchanged for an
 * empty arena) and then adds an FNV-1a hash of every player's id and the exact
 * bits of their numbers, so a difference in the last bit of a position changes it.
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
    for (const value of [player.x, player.y, player.vx, player.vy, player.aim]) {
      view.setFloat64(0, value, true);
      for (let i = 0; i < 8; i++) byte(view.getUint8(i));
    }
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
