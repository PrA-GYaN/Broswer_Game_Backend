/** Bot decisions (BOT-01, BOT-03, BOT-04, BOT-08), and whole matches between bots with game-core's rules. */
import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_SHIELD,
  ARENA_MAP,
  FIRE_INTERVAL_TICKS,
  LASER_DAMAGE,
  LASER_RANGE,
  MATCH_TICKS,
  castLaser,
  checkMatchEnd,
  createPlayer,
  createState,
  damagePlayer,
  hitboxOf,
  isOutsideZone,
  startMatch,
  stepWithActions,
  updateMatch,
  type GameState,
  type PlayerState,
} from "@pragyan0000/arena-game-core";
import { inputMsgSchema, type InputMsg } from "@pragyan0000/arena-protocol";
import { describe, expect, it } from "vitest";
import { BOT_DIFFICULTIES, createBotMemory, decide, type BotDifficulty, type BotMemory } from "../src/index.js";

const CENTRE = { x: ARENA_MAP.width / 2, y: ARENA_MAP.height / 2 };
const { easy, normal, hard } = BOT_DIFFICULTIES;
/** No error and no delay, so a test sees only the rule it is about. */
const EXACT: BotDifficulty = { reactionTicks: [6, 6], aimError: 0, fireDelayTicks: 0, dodgeChance: 0, healthSeekHp: 50 };

type Place = Partial<PlayerState> & { x: number; y: number };
/** A match with players at the given places and no pickups. */
function match(places: Record<string, Place>, tick = 0): GameState {
  const players = Object.entries(places).map(([id, place]) => ({ ...createPlayer(id, place.x, place.y), ...place }));
  const state = startMatch({ ...createState(7), players });
  return updateMatch({ ...state, tick, match: { ...state.match!, pickups: [] } });
}
/** The input after the bot has watched an unchanging scene for longer than its reaction time. */
function settled(state: GameState, difficulty: BotDifficulty = EXACT, id = "bot"): InputMsg {
  let memory = createBotMemory(id, 1, difficulty);
  let input: InputMsg | undefined;
  for (let i = 0; i < 15; i++) [input, memory] = decide(state, memory);
  return input!;
}

describe("decide", () => {
  it("is pure: the same state and memory give the same input, and neither is changed", () => {
    const state = match({ bot: CENTRE, foe: { x: 900, y: 400 } });
    const memory = createBotMemory("bot", 42, normal);
    const [before, stateBefore] = [structuredClone(memory), structuredClone(state)];
    expect(decide(state, memory)).toEqual(decide(state, memory));
    expect(memory).toEqual(before);
    expect(state).toEqual(stateBefore);
  });

  it("has nothing to say once it is dead or gone", () => {
    const memory = createBotMemory("bot", 1, normal);
    expect(decide(match({ bot: { ...CENTRE, alive: false, hp: 0 }, foe: CENTRE }), memory)[0]).toBeUndefined();
    expect(decide(match({ foe: CENTRE }), memory)[0]).toBeUndefined();
  });

  it("aims and fires at the nearest living enemy in range, and not at one out of range", () => {
    const near = settled(match({ bot: CENTRE, foe: { x: CENTRE.x, y: CENTRE.y - 200 }, far: { x: CENTRE.x + 280, y: CENTRE.y }, dead: { x: CENTRE.x + 50, y: CENTRE.y, alive: false } }));
    expect(near.aim).toBeCloseTo(-Math.PI / 2, 9);
    expect(near.actions & ACTION_FIRE).toBe(ACTION_FIRE);
    const far = settled(match({ bot: CENTRE, foe: { x: CENTRE.x + LASER_RANGE + 60, y: CENTRE.y } }));
    expect(far).toMatchObject({ actions: 0, move: { x: 1, y: 0 } });
  });

  it("doesn't ask for a shot that isn't ready", () => {
    expect(settled(match({ bot: { ...CENTRE, fireReadyAt: 50 }, foe: { x: CENTRE.x + 200, y: CENTRE.y } })).actions).toBe(0);
  });

  it("knows where the others are only after its reaction time, 200 to 400 ms", () => {
    for (const { reactionTicks } of [easy, normal, hard]) {
      expect(reactionTicks[0]).toBeGreaterThanOrEqual(6);
      expect(reactionTicks[1]).toBeLessThanOrEqual(12);
    }
    const right = match({ bot: CENTRE, foe: { x: CENTRE.x + 200, y: CENTRE.y } });
    const left = match({ bot: CENTRE, foe: { x: CENTRE.x - 200, y: CENTRE.y } });
    let memory = createBotMemory("bot", 1, EXACT);
    for (let i = 0; i < 10; i++) [, memory] = decide(right, memory);
    const aims = Array.from({ length: 7 }, () => {
      const [input, next] = decide(left, memory);
      memory = next;
      return Math.round(Math.abs(input!.aim));
    });
    expect(aims).toEqual([0, 0, 0, 0, 0, 0, 3]);
  });

  it("goes back into the zone first, whatever else is going on", () => {
    // 100 s in, the zone's radius is 360.
    const state = match({ bot: { x: 100, y: CENTRE.y, hp: 10 }, foe: { x: 100, y: 200 } }, 3_000);
    expect(isOutsideZone(state.match!.zone, state.players.find((p) => p.id === "bot")!)).toBe(true);
    expect(settled(state).move).toEqual({ x: 1, y: 0 });
  });

  it("leaves for the next zone before the shrink", () => {
    const place = { bot: { x: CENTRE.x - 600, y: CENTRE.y }, foe: { x: CENTRE.x - 600, y: CENTRE.y - 400 } };
    expect(settled(match(place, 1_000)).move).toEqual({ x: 0, y: -1 }); // radius 700, and 520 from 1800 on
    expect(settled(match(place, 1_700)).move).toEqual({ x: 1, y: 0 });
  });

  it("fetches health when it is low, but only from inside the zone", () => {
    const pickup = { id: 1, kind: "health", x: CENTRE.x, y: CENTRE.y + 300 } as const;
    const scene = (hp: number, tick = 0) => {
      const state = match({ bot: { ...CENTRE, hp }, foe: { x: CENTRE.x, y: CENTRE.y - 290 } }, tick);
      return { ...state, match: { ...state.match!, pickups: [{ ...pickup, id: 2, kind: "cooldown_reset" as const, x: CENTRE.x - 30 }, pickup] } };
    };
    expect(settled(scene(40)).move).toEqual({ x: 0, y: 1 });
    expect(settled(scene(100)).move).toEqual({ x: 0, y: -1 });
    expect(settled(scene(40, 3_700)).move).toEqual({ x: 0, y: -1 }); // radius 220
  });

  it("dodges a shot at itself with a dash to the side, or with the shield while the dash cools down", () => {
    const shot = (bot: Partial<PlayerState>, aim = Math.PI) =>
      match({ bot: { ...CENTRE, fireReadyAt: 999, ...bot }, foe: { x: CENTRE.x + 200, y: CENTRE.y, aim, fireReadyAt: 100 + FIRE_INTERVAL_TICKS - 2 } }, 100);
    const reaction = (state: GameState, difficulty: BotDifficulty) => {
      let memory = createBotMemory("bot", 1, difficulty);
      const inputs = Array.from({ length: 12 }, () => {
        const [input, next] = decide(state, memory);
        memory = next;
        return input!;
      });
      return inputs.filter((i) => i.actions !== 0);
    };
    const always = { ...EXACT, dodgeChance: 1 };
    const [dash, ...more] = reaction(shot({}), always);
    expect(dash).toMatchObject({ actions: ACTION_DASH, move: { x: 0 } });
    expect(Math.abs(dash!.move.y)).toBe(1);
    expect(more).toEqual([]); // one reaction to one shot
    expect(reaction(shot({ dashReadyAt: 999 }), always)).toMatchObject([{ actions: ACTION_SHIELD }]);
    expect(reaction(shot({}, 0), always)).toEqual([]); // aimed elsewhere
    expect(reaction(shot({}), EXACT)).toEqual([]); // a chance of 0
  });
});

/** Plays a match between bots with the server's order of steps. Every input is checked against the protocol. */
function play(seed: number, difficulties: Record<string, BotDifficulty>, limit = MATCH_TICKS) {
  const ids = Object.keys(difficulties);
  let state = startMatch({ ...createState(seed), players: ids.map((id, i) => createPlayer(id, CENTRE.x - 500 + (1000 * i) / Math.max(1, ids.length - 1), CENTRE.y + (i % 2 ? 150 : -150))) });
  const memories = new Map<string, BotMemory>(ids.map((id) => [id, createBotMemory(id, seed, difficulties[id]!)]));
  const shots: Record<string, number> = Object.fromEntries(ids.map((id) => [id, 0]));
  const hits = { ...shots };
  let refused = 0;
  while (!state.match!.end && state.tick < limit) {
    const inputs = new Map<string, InputMsg>();
    for (const [id, memory] of memories) {
      const [input, next] = decide(state, memory);
      memories.set(id, next);
      if (input) inputs.set(id, inputMsgSchema.parse(input));
    }
    const { state: moved, actions } = stepWithActions(state, inputs);
    state = moved;
    for (const [id, result] of actions) {
      if (result.onCooldown || result.whileDead) refused++;
      if (!(result.accepted & ACTION_FIRE)) continue;
      shots[id]!++;
      const hit = castLaser(state.players.find((p) => p.id === id)!, inputs.get(id)!.aim, state.players.filter((p) => p.id !== id && p.alive).map(hitboxOf));
      if (hit) hits[id]!++;
      if (hit) state = damagePlayer(state, hit.id, LASER_DAMAGE, id);
    }
    state = checkMatchEnd(updateMatch(state));
  }
  return { state, shots, hits, refused };
}

describe("matches between bots", () => {
  it("are played with valid inputs only, never ask for what isn't ready, and repeat exactly from the seed", () => {
    const six = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`bot-${i}`, normal]));
    const first = play(3, six);
    expect(first.refused).toBe(0);
    expect(Object.values(first.shots).reduce((a, b) => a + b)).toBeGreaterThan(10);
    expect(first.state.match!.participants.some((p) => p.eliminations > 0)).toBe(true);
    expect(play(3, six)).toEqual(first);
    expect(play(4, six).state).not.toEqual(first.state);
  });

  it("are won by the better bots: difficulty changes accuracy, fire rate and results (R80-03-00)", () => {
    const totals = { easy: { shots: 0, hits: 0, wins: 0 }, hard: { shots: 0, hits: 0, wins: 0 } };
    for (let seed = 1; seed <= 30; seed++) {
      const { state, shots, hits } = play(seed, { easy, hard });
      for (const id of ["easy", "hard"] as const) {
        totals[id].shots += shots[id]!;
        totals[id].hits += hits[id]!;
        if (state.match!.participants.find((p) => p.id === id)!.eliminatedAt === null) totals[id].wins++;
      }
    }
    expect(totals.hard.hits / totals.hard.shots).toBeGreaterThan(1.5 * (totals.easy.hits / totals.easy.shots));
    expect(totals.hard.wins).toBeGreaterThanOrEqual(24);
    expect(totals.hard.wins).toBeGreaterThan(totals.easy.wins);
  });
});
