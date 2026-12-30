/** Matches between bots in the 3D mode without a server, as in balance.ts: game-core and bot-brain with the server's order of steps. */
import { NavMap, createBotMemory3d, decide3d, type BotDifficulty, type BotMemory3d } from "@arena/bot-brain";
import {
  ACTION_FIRE,
  ACTION_RELOAD,
  ARENA_3D,
  type Map3d,
  type World3d,
  addPlayer3d,
  checkMatchEnd,
  createState3d,
  createWorld3d,
  shoot3d,
  standings,
  startMatch3d,
  stepWithActions3d,
  updateMatch3d,
  type GameState3d,
  type GunId,
  type PlayerInput3d,
  type Shot3d,
} from "@pragyan0000/arena-game-core";
import type { Performance } from "./balance.js";

const prepared = new Map<string, { readonly world: World3d; readonly nav: NavMap }>();
/** A map ready to play on. Working out the ways of a large one takes a while, so it is done once. */
function prepare(map: Map3d): { readonly world: World3d; readonly nav: NavMap } {
  let ready = prepared.get(map.id);
  if (!ready) {
    const world = createWorld3d(map);
    prepared.set(map.id, (ready = { world, nav: new NavMap(world) }));
  }
  return ready;
}

export interface MatchReport3d {
  readonly state: GameState3d;
  /** `spawn` is where they started, as a place in the map's list. */
  readonly players: ReadonlyArray<Performance & { readonly spawn: number }>;
}

/** Plays one match to its end, with one bot for each gun in the list. `watch` sees every tick. */
export function playMatch3d(seed: number, weapons: readonly GunId[], difficulty: BotDifficulty, watch?: (state: GameState3d, shots: readonly Shot3d[]) => void, map: Map3d = ARENA_3D): MatchReport3d {
  const { world, nav } = prepare(map);
  let state = createState3d(seed);
  const memories = new Map<string, BotMemory3d>();
  const counts = new Map<string, { shots: number; reloads: number; hits: number; refused: number }>();
  weapons.forEach((weapon, i) => {
    const id = `bot-${i + 1}`;
    state = addPlayer3d(world, state, id, weapon);
    memories.set(id, createBotMemory3d(id, seed, difficulty));
    counts.set(id, { shots: 0, reloads: 0, hits: 0, refused: 0 });
  });
  const spawnOf = new Map(state.players.map((p) => [p.id, map.spawns.findIndex((s) => Math.abs(s.x - p.x) + Math.abs(s.z - p.z) < 1)]));
  state = startMatch3d(world, state);
  while (!state.match!.end) {
    const inputs = new Map<string, PlayerInput3d>();
    for (const [id, memory] of memories) {
      const [input, next] = decide3d(world, nav, state, memory);
      memories.set(id, next);
      if (input) inputs.set(id, input);
    }
    const { state: moved, actions } = stepWithActions3d(world, state, inputs);
    state = moved;
    const shots: Shot3d[] = [];
    for (const [id, result] of actions) {
      const count = counts.get(id)!;
      if (result.onCooldown || result.whileDead) count.refused++;
      if (result.accepted & ACTION_RELOAD || (result.accepted & ACTION_FIRE && moved.players.find((p) => p.id === id)!.ammo === 0)) count.reloads++;
      if (!(result.accepted & ACTION_FIRE)) continue;
      count.shots++;
      const fired = shoot3d(world, state, id);
      state = fired.state;
      if (!fired.shot) continue; // killed in this very tick
      shots.push(fired.shot);
      count.hits += fired.shot.ends.filter((end) => end.targetId !== null).length;
    }
    state = checkMatchEnd(updateMatch3d(world, state));
    watch?.(state, shots);
  }
  const players = standings(state).map((standing) => ({ ...standing, ...counts.get(standing.id)!, spawn: spawnOf.get(standing.id)!, weapon: weapons[Number(standing.id.slice(4)) - 1]! }));
  return { state, players };
}
