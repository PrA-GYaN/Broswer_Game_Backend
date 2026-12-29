/** Matches between bots in the 3D mode without a server, as in balance.ts: game-core and bot-brain with the server's order of steps. */
import { NavMap, createBotMemory3d, decide3d, type BotDifficulty, type BotMemory3d } from "@arena/bot-brain";
import {
  ACTION_FIRE,
  ACTION_RELOAD,
  ARENA_3D,
  addPlayer3d,
  advanceGuns3d,
  checkMatchEnd,
  createState3d,
  createWorld3d,
  shoot3d,
  standings,
  startMatch3d,
  stepWithActions3d,
  updateMatch3d,
  type BulletEnd3d,
  type GameState3d,
  type GunId,
  type PlayerInput3d,
} from "@pragyan0000/arena-game-core";
import type { MatchReport, Performance } from "./balance.js";

const world = createWorld3d(ARENA_3D);
let nav: NavMap | undefined;

export type MatchReport3d = Omit<MatchReport, "state"> & { readonly state: GameState3d };

/** Plays one match to its end, with one bot for each gun in the list. `watch` sees every tick. */
export function playMatch3d(seed: number, weapons: readonly GunId[], difficulty: BotDifficulty, watch?: (state: GameState3d, ended: readonly BulletEnd3d[]) => void): MatchReport3d {
  nav ??= new NavMap(world);
  let state = createState3d(seed);
  const memories = new Map<string, BotMemory3d>();
  const counts = new Map<string, { shots: number; reloads: number; hits: number; refused: number }>();
  weapons.forEach((weapon, i) => {
    const id = `bot-${i + 1}`;
    state = addPlayer3d(world, state, id, weapon);
    memories.set(id, createBotMemory3d(id, seed, difficulty));
    counts.set(id, { shots: 0, reloads: 0, hits: 0, refused: 0 });
  });
  let peakBullets = 0;
  state = startMatch3d(world, state);
  while (!state.match!.end) {
    const inputs = new Map<string, PlayerInput3d>();
    for (const [id, memory] of memories) {
      const [input, next] = decide3d(world, nav, state, memory);
      memories.set(id, next);
      if (input) inputs.set(id, input);
    }
    const before = state.players;
    const { state: moved, actions } = stepWithActions3d(world, state, inputs);
    const flown = advanceGuns3d(world, moved, before);
    state = flown.state;
    for (const [id, result] of actions) {
      const count = counts.get(id)!;
      if (result.onCooldown || result.whileDead) count.refused++;
      if (result.accepted & ACTION_RELOAD || (result.accepted & ACTION_FIRE && moved.players.find((p) => p.id === id)!.ammo === 0)) count.reloads++;
      if (!(result.accepted & ACTION_FIRE)) continue;
      count.shots++;
      state = shoot3d(world, state, id).state;
    }
    for (const { shooterId, targetId } of flown.ended) if (targetId !== null) counts.get(shooterId)!.hits++;
    peakBullets = Math.max(peakBullets, state.guns.bullets.length);
    state = checkMatchEnd(updateMatch3d(world, state));
    watch?.(state, flown.ended);
  }
  const players = standings(state).map((standing): Performance => ({ ...standing, ...counts.get(standing.id)!, weapon: weapons[Number(standing.id.slice(4)) - 1]! }));
  return { state, players, peakBullets };
}
