/** Bot decisions (BOT-01, BOT-03, BOT-04, BOT-08), and whole matches between bots with game-core's rules. */
import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_RELOAD,
  ACTION_SHIELD,
  ARENA_MAP,
  FIRE_INTERVAL_TICKS,
  GUNS,
  LASER_DAMAGE,
  LASER_RANGE,
  MATCH_TICKS,
  WEAPON_IDS,
  advanceBullets,
  castLaser,
  checkMatchEnd,
  createPlayer,
  createState,
  damagePlayer,
  fireGun,
  hitboxOf,
  isOutsideZone,
  startMatch,
  step,
  stepWithActions,
  updateMatch,
  type GameState,
  type GunId,
  type PlayerState,
} from "@pragyan0000/arena-game-core";
import { inputMsgSchema, type InputMsg } from "@pragyan0000/arena-protocol";
import { describe, expect, it } from "vitest";
import { BOT_DIFFICULTIES, TACTICS, createBotMemory, decide, type BotDifficulty, type BotMemory } from "../src/index.js";

const CENTRE = { x: ARENA_MAP.width / 2, y: ARENA_MAP.height / 2 };
const { easy, normal, hard } = BOT_DIFFICULTIES;
/** No error and no delay, so a test sees only the rule it is about. */
const EXACT: BotDifficulty = { reactionTicks: [6, 6], aimError: 0, aimError3d: 0, recoilControl: 1, fireDelayTicks: 0, dodgeChance: 0, healthSeekHp: 50 };

type Place = Partial<PlayerState> & { x: number; y: number };
/** A match with players at the given places and no pickups. */
function match(places: Record<string, Place>, tick = 0): GameState {
  const players = Object.entries(places).map(([id, place]) => ({ ...createPlayer(id, place.x, place.y, place.weapon), ...place }));
  const state = startMatch({ ...createState(7), players });
  return updateMatch({ ...state, tick, match: { ...state.match!, pickups: [] } });
}
/** The input after the bot has watched a scene, in which only its own aim changes, for longer than its reaction time and a turn. */
function settled(state: GameState, difficulty: BotDifficulty = EXACT, id = "bot"): InputMsg {
  let memory = createBotMemory(id, 1, difficulty);
  let input: InputMsg | undefined;
  for (let i = 0; i < 20; i++) {
    [input, memory] = decide(state, memory);
    const { aim } = input!;
    state = { ...state, players: state.players.map((p) => (p.id === id ? { ...p, aim } : p)) };
  }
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

  it("keeps to its target while somebody else is about as near, and turns to one who is much nearer", () => {
    const foes = (left: number, aim: number) => match({ bot: { ...CENTRE, aim }, right: { x: CENTRE.x + 200, y: CENTRE.y }, left: { x: CENTRE.x - left, y: CENTRE.y } });
    let memory = createBotMemory("bot", 1, EXACT);
    let aim = 0;
    const watch = (left: number) => {
      for (let i = 0; i < 20; i++) {
        const [input, next] = decide(foes(left, aim), memory);
        [memory, aim] = [next, input!.aim];
      }
      return Math.abs(aim);
    };
    expect(watch(220)).toBe(0);
    expect(watch(170)).toBe(0);
    expect(watch(100)).toBeGreaterThan(3);
  });

  it("holds a direction for a moment, also between two that are as good", () => {
    // The foe is a sixteenth of a turn off the axis: in between two of the eight ways to run.
    const heading = Math.PI / 8;
    let state = match({ bot: { ...CENTRE, x: 300 }, foe: { x: 300 + 900 * Math.cos(heading), y: CENTRE.y + 900 * Math.sin(heading) } });
    let memory = createBotMemory("bot", 1, EXACT);
    const ways: string[] = [];
    for (let i = 0; i < 60; i++) {
      const [input, next] = decide(state, memory);
      memory = next;
      ways.push(JSON.stringify(input!.move));
      state = stepWithActions(state, new Map([["bot", input!]])).state;
    }
    const changes = ways.flatMap((way, i) => (i > 0 && way !== ways[i - 1] ? [i] : []));
    expect(changes.length).toBeGreaterThan(1);
    for (let i = 1; i < changes.length; i++) expect(changes[i]! - changes[i - 1]!).toBeGreaterThanOrEqual(10);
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
    const turns = Array.from({ length: 7 }, () => {
      const [input, next] = decide(left, memory);
      memory = next;
      return input!.aim !== 0;
    });
    expect(turns).toEqual([false, false, false, false, false, false, true]);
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

const GUN_IDS = WEAPON_IDS.filter((id) => id !== "laser");

describe("decide with a gun (BOT-09, R80-10-00)", () => {
  it.each(WEAPON_IDS)("%s: fires within its own range only, and keeps its own distance", (weapon) => {
    const { fire, approach, retreat } = TACTICS[weapon];
    const at = (away: number) => settled(match({ bot: { ...CENTRE, x: 300, weapon }, foe: { x: 300 + away, y: CENTRE.y } }));
    expect(at(fire).actions & ACTION_FIRE).toBe(ACTION_FIRE);
    expect(at(fire + 60).actions & ACTION_FIRE).toBe(0);
    expect(at(approach + 10).move).toEqual({ x: 1, y: 0 });
    if (retreat > 0) expect(at(retreat - 10).move.x).toBe(-1);
    if (weapon !== "laser") expect(fire).toBeLessThan(GUNS[weapon].range);
  });

  it.each(GUN_IDS)("%s: hits a target that runs across, by aiming ahead of it; a laser is aimed at where it was", (weapon) => {
    /** The foe runs down past the bot, which has watched for a while and then fires once. */
    const run = (bot: "laser" | GunId, away: number) => {
      let state = match({ bot: { x: 400, y: 400, weapon: bot, fireReadyAt: 20 }, foe: { x: 400 + away, y: 200 } });
      let memory = createBotMemory("bot", 1, EXACT);
      let foeAt = 0;
      const down = { move: { x: 0, y: 1 }, aim: 0, actions: 0 };
      for (let tick = 1; tick <= 60; tick++) {
        const before = state.players;
        const [input, next] = decide(state, memory);
        memory = next;
        const { state: moved, actions } = stepWithActions(state, new Map([["foe", down], ["bot", { ...input!, move: { x: 0, y: 0 } }]]));
        const flown = advanceBullets(moved, before);
        state = flown.state;
        const hit = flown.ended.find((e) => e.targetId === "foe");
        if (hit) return { hit, foeAt, aim: input!.aim };
        if (actions.get("bot")!.accepted & ACTION_FIRE) {
          const foe = before.find((p) => p.id === "foe")!;
          foeAt = Math.atan2(foe.y - 400, foe.x - 400);
          if (bot === "laser") return { hit: undefined, foeAt, aim: input!.aim };
          state = fireGun(state, "bot", input!.aim).state;
          expect(input!.aim).toBeGreaterThan(foeAt);
        }
      }
      return { hit: undefined, foeAt, aim: 0 };
    };
    expect(run(weapon, Math.min(400, 0.7 * GUNS[weapon].range)).hit).toMatchObject({ reason: "hit" });
    const laser = run("laser", 250);
    expect(laser.aim).toBeLessThan(laser.foeAt);
  });

  it("asks for a reload when half the magazine is gone and nobody is near, and for nothing while it lasts", () => {
    const scene = (bot: Partial<PlayerState>, away = 700) => settled(match({ bot: { x: 100, y: CENTRE.y, weapon: "smg", ...bot }, foe: { x: 100 + away, y: CENTRE.y } }));
    expect(scene({ ammo: 14 }).actions).toBe(ACTION_RELOAD);
    expect(scene({ ammo: 15 }).actions).toBe(0);
    expect(scene({ ammo: 14, reloadUntil: 40 }).actions).toBe(0);
    expect(scene({ ammo: 14 }, 200).actions).toBe(ACTION_FIRE);
    expect(scene({ ammo: 0, reloadUntil: 40 }, 200).actions).toBe(0);
    expect(scene({ weapon: "laser", ammo: 0 }).actions).toBe(0);
  });

  it("never raises a shield it doesn't have, and notices shots at the shooter's own pace", () => {
    const reaction = (bot: Partial<PlayerState>, weapon: GunId) => {
      const state = match({ bot: { ...CENTRE, fireReadyAt: 999, ...bot }, foe: { x: CENTRE.x + 200, y: CENTRE.y, aim: Math.PI, weapon, fireReadyAt: 98 + GUNS[weapon].fireIntervalTicks } }, 100);
      let memory = createBotMemory("bot", 1, { ...EXACT, dodgeChance: 1 });
      return Array.from({ length: 12 }, () => {
        const [input, next] = decide(state, memory);
        memory = next;
        return input!.actions;
      }).filter((actions) => actions !== 0);
    };
    expect(reaction({}, "sniper")).toEqual([ACTION_DASH]);
    expect(reaction({ dashReadyAt: 999 }, "sniper")).toEqual([ACTION_SHIELD]);
    expect(reaction({ dashReadyAt: 999, weapon: "pistol" }, "sniper")).toEqual([]);
  });

  it("dashes out of the way of a bullet from somebody who isn't its target, once", () => {
    const start = match({ bot: { x: 900, y: CENTRE.y, fireReadyAt: 999 }, near: { x: 900, y: CENTRE.y + 150 }, far: { x: 200, y: CENTRE.y, weapon: "sniper" } });
    const inputsAfter = (aim: number) => {
      let state = fireGun(start, "far", aim).state;
      let memory = createBotMemory("bot", 1, { ...EXACT, reactionTicks: [3, 3], dodgeChance: 1 });
      const inputs: InputMsg[] = [];
      while (state.guns.bullets.length > 0) {
        const [input, next] = decide(state, memory);
        memory = next;
        inputs.push(input!);
        state = advanceBullets(step(state), state.players).state;
      }
      return inputs.filter((i) => i.actions & ACTION_DASH);
    };
    const dodges = inputsAfter(0);
    expect(dodges).toHaveLength(1);
    expect(dodges[0]!.move).toMatchObject({ x: 0 });
    expect(inputsAfter(0.3)).toEqual([]);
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
