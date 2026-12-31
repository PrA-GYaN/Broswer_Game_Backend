/** Bots in the 3D mode (BOT-10, S8-T10): finding the way, seeing, aiming. Whole matches are in apps/bots. */
import {
  ACTION_FIRE,
  ACTION_JUMP,
  ACTION_RELOAD,
  ACTION_SCOPE,
  ACTION_USE,
  ARENA_3D,
  CITADEL,
  MAX_HP,
  PLAYER_SPEED,
  ZONE_SHRINK_INTERVAL_TICKS,
  addPlayer3d,
  createState3d,
  createWorld3d,
  moveBody,
  shoot3d,
  spawnBody,
  startMatch3d,
  stepWithActions3d,
  updateMatch3d,
  type Body,
  type GameState3d,
  type GunId,
  type PlayerState3d,
  type Vec3,
} from "@pragyan0000/arena-game-core";
import { input3dMsgSchema, type Input3dMsg } from "@pragyan0000/arena-protocol";
import { describe, expect, it } from "vitest";
import { BOT_DIFFICULTIES, NavMap, createBotMemory3d, decide3d, type BotDifficulty } from "../src/index.js";
import { steerTo } from "../src/nav.js";

const world = createWorld3d(ARENA_3D);
const nav = new NavMap(world);
/** No error and no delay, so a test sees only the rule it is about. */
const EXACT: BotDifficulty = { reactionTicks: [6, 6], aimError: 0, aimError3d: 0, recoilControl: 1, fireDelayTicks: 0, dodgeChance: 0, healthSeekHp: 50 };

function scene(places: Record<string, Partial<PlayerState3d>>, tick = 0): GameState3d {
  let state = createState3d(1);
  for (const [id, { weapon = "pistol" }] of Object.entries(places)) state = addPlayer3d(world, state, id, weapon as GunId);
  state = { ...state, players: state.players.map((p) => ({ ...p, y: 1 / 32, ...places[p.id] })) };
  state = startMatch3d(world, state);
  return updateMatch3d(world, { ...state, tick, match: { ...state.match!, pickups: [] } });
}
/** The input after the bot has watched a scene, in which only its own view changes, for longer than its reaction time and a turn. After 15 ticks it would think it is stuck. */
function settled(state: GameState3d, difficulty = EXACT): Input3dMsg {
  let memory = createBotMemory3d("bot", 1, difficulty);
  let input: Input3dMsg | undefined;
  for (let i = 0; i < 14; i++) {
    [input, memory] = decide3d(world, nav, state, memory);
    const { yaw, pitch } = input!;
    state = { ...state, players: state.players.map((p) => (p.id === "bot" ? { ...p, yaw, pitch } : p)) };
  }
  return input3dMsgSchema.parse(input);
}

describe("the map as bots know it", () => {
  it("has every level, and a way from every place to every other", () => {
    const heights = new Set(nav.places.map((p) => Math.round(p.y)));
    for (const height of [0, 50, 100, 120]) expect(heights).toContain(height);
    let missing = 0;
    for (let to = 0; to < nav.places.length; to++) for (let from = 0; from < nav.places.length; from++) if (from !== to && !nav.next(from, to)) missing++;
    expect(missing).toBe(0);
  });

  it("can be kept as JSON, so that a server needn't work it out again (S10-T03)", () => {
    const kept = new NavMap(world, JSON.parse(JSON.stringify(nav.data())) as ReturnType<NavMap["data"]>);
    expect([kept.places, kept.links, kept.raised]).toEqual([nav.places, nav.links, nav.raised]);
    for (let i = 0; i < nav.places.length; i += 7) {
      expect(kept.next(i, 0)).toEqual(nav.next(i, 0));
      expect(kept.placeAt(nav.places[i]!)).toBe(nav.placeAt(nav.places[i]!));
    }
  });

  it("covers every spot a pickup could lie on", () => {
    // Under and on the bridge are two places.
    const under = nav.placeAt({ x: 780, y: 0, z: 600 });
    const on = nav.placeAt({ x: 780, y: 120, z: 600 });
    expect([nav.places[under]!.y, nav.places[on]!.y].map(Math.round)).toEqual([0, 120]);
    // Inside a wall, outside the map and far up there is still a nearest place.
    for (const at of [{ x: 1020, y: 0, z: 200 }, { x: -500, y: 0, z: 9_000 }, { x: 800, y: 900, z: 600 }]) expect(nav.places[nav.placeAt(at)]).toBeDefined();
  });

  it("knows where somebody can run straight on without a look at the way", () => {
    let straight = 0;
    let blocked = 0;
    for (let i = 0; i < nav.places.length; i += 5) {
      const from = nav.places[i]!;
      for (let k = i % 3; k < nav.places.length; k += 17) {
        const to = nav.places[k]!;
        const away = Math.hypot(to.x - from.x, to.z - from.z);
        if (i === k || away > 300 || Math.abs(to.y - from.y) > 1) continue;
        if (!nav.isStraight(world, from, to)) {
          blocked++;
          continue;
        }
        straight++;
        let body: Body = { ...spawnBody(world, "bot", 0), x: from.x, y: from.y, z: from.z, vx: 0, vy: 0, vz: 0, grounded: true };
        for (let tick = 0; tick < Math.ceil(away / PLAYER_SPEED); tick++) {
          body = moveBody(world, body, { move: steerTo(body, to), yaw: 0, pitch: 0, actions: 0 });
          expect(Math.abs(body.y - from.y)).toBeLessThan(2);
        }
        expect(Math.hypot(body.x - to.x, body.z - to.z)).toBeLessThan(1);
      }
    }
    expect(straight).toBeGreaterThan(300);
    expect(blocked).toBeGreaterThan(30);
  });

  it("leads a body to every part of the map without standing still for 3 s (S8 AC7)", { timeout: 30_000 }, () => {
    const visited: Vec3[] = [];
    // One of each part: every eleventh place, which goes through all levels.
    for (let to = 0; to < nav.places.length; to += 11) {
      const target = { ...nav.places[to]!, vx: 0, vy: 0, vz: 0, alive: true };
      let body: Body = spawnBody(world, "bot", to);
      let memory = createBotMemory3d("bot", to, { ...EXACT, healthSeekHp: MAX_HP + 1 });
      let state = scene({ bot: {} });
      // It wants the one health pickup, and there is nobody else.
      state = { ...state, match: { ...state.match!, zone: { ...state.match!.zone, radius: 5_000 }, pickups: [{ id: 1, kind: "health", x: target.x, y: target.y, z: target.z }] } };
      let still = 0;
      for (let t = 0; Math.hypot(body.x - target.x, body.y - target.y, body.z - target.z) > 10; t++) {
        const [input, next] = decide3d(world, nav, { ...state, tick: t, match: { ...state.match!, startTick: t }, players: [{ ...state.players[0]!, ...body }] }, memory);
        memory = next;
        const moved = moveBody(world, body, input!);
        still = Math.hypot(moved.x - body.x, moved.z - body.z) < 1 ? still + 1 : 0;
        body = moved;
        if (t > 900 || still > 90) throw new Error(`stuck at ${JSON.stringify(body)} on the way to ${JSON.stringify(target)}`);
      }
      visited.push(body);
    }
    expect(visited.length).toBeGreaterThan(100);
  });
});

describe("Citadel as bots know it (S10 AC6)", () => {
  const citadel = createWorld3d(CITADEL);
  const ways = new NavMap(citadel);

  it("has the raised spots, every pickup place, and a way from everywhere to the court and back", () => {
    const heights = new Set(ways.places.map((p) => Math.round(p.y)));
    for (const height of [0, 50, 100]) expect(heights).toContain(height);
    const court = ways.placeAt({ x: 1500, y: 50, z: 1200 });
    ways.places.forEach((place, i) => {
      if (i !== court && !(ways.next(i, court) && ways.next(court, i))) throw new Error(`cut off: ${JSON.stringify(place)}`);
    });
    for (const at of CITADEL.pickupPlaces!) {
      const place = ways.places[ways.placeAt(at)]!;
      expect(Math.hypot(place.x - at.x, place.z - at.z)).toBeLessThan(40);
      expect(Math.abs(place.y - at.y)).toBeLessThan(20);
    }
  }, 30_000); // seconds of work on a busy computer

  it("leads a body from each spawn point to every part without standing still for 3 s", { timeout: 60_000 }, () => {
    const empty = startMatch3d(citadel, addPlayer3d(citadel, createState3d(1), "bot", "pistol"));
    let arrived = 0;
    for (let to = 0; to < ways.places.length; to += 31) {
      const target = ways.places[to]!;
      let body: Body = spawnBody(citadel, "bot", to);
      let memory = createBotMemory3d("bot", to, { ...EXACT, healthSeekHp: MAX_HP + 1 });
      let still = 0;
      for (let t = 0; Math.hypot(body.x - target.x, body.y - target.y, body.z - target.z) > 10; t++) {
        const match = { ...empty.match!, startTick: t, zone: { ...empty.match!.zone, radius: 9_000 }, pickups: [{ id: 1, kind: "health" as const, ...target }] };
        const [input, next] = decide3d(citadel, ways, { ...empty, tick: t, match, players: [{ ...empty.players[0]!, ...body }] }, memory);
        memory = next;
        const moved = moveBody(citadel, body, input!);
        still = Math.hypot(moved.x - body.x, moved.z - body.z) < 1 ? still + 1 : 0;
        body = moved;
        if (t > 900 || still > 90) throw new Error(`stuck at ${JSON.stringify(body)} on the way to ${JSON.stringify(target)}`);
      }
      arrived++;
    }
    expect(arrived).toBeGreaterThan(100);
  });
});

describe("a 3D bot", () => {
  it("is pure, and has nothing to say once it is dead or gone", () => {
    const state = scene({ bot: { x: 100, z: 1150 }, foe: { x: 400, z: 1150 } });
    const memory = createBotMemory3d("bot", 42, BOT_DIFFICULTIES.normal);
    const before = structuredClone(memory);
    expect(decide3d(world, nav, state, memory)).toEqual(decide3d(world, nav, state, memory));
    expect(memory).toEqual(before);
    expect(decide3d(world, nav, scene({ foe: {} }), memory)[0]).toBeUndefined();
    expect(decide3d(world, nav, scene({ bot: { alive: false }, foe: {} }), memory)[0]).toBeUndefined();
  });

  it("shoots at what it sees, and never through a wall", () => {
    const seen = settled(scene({ bot: { x: 100, z: 1150 }, foe: { x: 300, z: 1150 } }));
    expect(seen.actions & ACTION_FIRE).toBe(ACTION_FIRE);
    expect(seen.yaw).toBeCloseTo(0, 5);
    // The cover from x = 1000 to 1040 is between them, 150 high.
    const hidden = settled(scene({ bot: { x: 960, z: 220 }, foe: { x: 1080, z: 220 } }));
    expect(hidden.actions & ACTION_FIRE).toBe(0);
    // It goes to look for them instead.
    expect(Math.hypot(hidden.move.x, hidden.move.z)).toBeGreaterThan(0.5);
  });

  /** Lets a bot without errors fight somebody who stands still, by the game's rules, for so many shots. */
  function duel(weapon: GunId, away: number, shots: number) {
    let state = scene({ bot: { x: 100, z: 1150, weapon }, foe: { x: 100 + away, z: 1150 } });
    let memory = createBotMemory3d("bot", 1, EXACT);
    const fired: Array<{ hits: number; unrest: number; scoped: boolean }> = [];
    for (let t = 0; fired.length < shots; t++) {
      if (t > 900) throw new Error("it never shot");
      state = { ...state, players: state.players.map((p) => (p.id === "foe" ? { ...p, hp: 1000 } : p)) };
      const [input, next] = decide3d(world, nav, state, memory);
      memory = next;
      const { state: moved, actions } = stepWithActions3d(world, state, new Map([["bot", input!]]));
      expect(actions.get("bot")!.onCooldown).toBe(0);
      state = moved;
      if (!(actions.get("bot")!.accepted & ACTION_FIRE)) continue;
      const result = shoot3d(world, state, "bot", input);
      fired.push({ hits: result.shot!.ends.filter((e) => e.targetId === "foe").length, unrest: state.players.find((p) => p.id === "bot")!.unrest, scoped: (input!.actions & ACTION_SCOPE) !== 0 });
      state = result.state;
    }
    return fired;
  }

  it.each([["pistol", 1200], ["smg", 700], ["sniper", 1300]] as const)("without errors hits with the %s from %d away, standing still for each shot (S10-T11)", (weapon, away) => {
    const shots = duel(weapon, away, 4);
    expect(shots.filter((s) => s.hits > 0).length).toBeGreaterThanOrEqual(3);
    for (const shot of shots) expect(shot).toMatchObject({ unrest: 0, scoped: weapon === "sniper" });
  });

  it("shoots the smg and the shotgun on the move up close", () => {
    for (const weapon of ["smg", "shotgun"] as const) expect(duel(weapon, 250, 6).some((s) => s.unrest > 0 && s.hits > 0)).toBe(true);
  });

  it("opens a closed door on its way, and only then (S10-T11)", () => {
    const citadel = createWorld3d(CITADEL);
    const ways = new NavMap(citadel);
    const journey = (open: boolean) => {
      let state = startMatch3d(citadel, addPlayer3d(citadel, createState3d(1), "bot", "pistol"));
      const goal = { x: 1100, y: 0, z: 970 };
      state = { ...state, doors: state.doors.map((d) => ({ ...d, open })), players: state.players.map((p) => ({ ...p, x: 700, y: 1 / 32, z: 970, hp: 10 })), match: { ...state.match!, pickups: [{ id: 1, kind: "health", ...goal }] } };
      let memory = createBotMemory3d("bot", 1, EXACT);
      let uses = 0;
      while (Math.hypot(state.players[0]!.x - goal.x, state.players[0]!.z - goal.z) > 40) {
        if (state.tick > 200) throw new Error(`stuck at ${JSON.stringify(state.players[0])}`);
        const [input, next] = decide3d(citadel, ways, state, memory);
        memory = next;
        if (input!.actions & ACTION_USE) uses++;
        state = stepWithActions3d(citadel, state, new Map([["bot", input!]])).state;
      }
      return { uses, open: state.doors[0]!.open };
    };
    expect(journey(false)).toEqual({ uses: 1, open: true });
    expect(journey(true)).toEqual({ uses: 0, open: true });
  });

  it("with a sniper looks around from a raised spot, and goes on after a while (S10-T11)", () => {
    // The foe stands behind the walls of the other half.
    let state = scene({ bot: { x: 100, z: 1150, weapon: "sniper" }, foe: { x: 1500, z: 100 } });
    let memory = createBotMemory3d("bot", 1, EXACT);
    let [up, last] = [0, 0];
    for (let t = 0; t < 600; t++) {
      const [input, next] = decide3d(world, nav, { ...state, match: { ...state.match!, startTick: state.tick } }, memory);
      memory = next;
      state = stepWithActions3d(world, state, new Map([["bot", input!]])).state;
      const { y, grounded } = state.players.find((p) => p.id === "bot")!;
      if (grounded && y > 90) [up, last] = [up + 1, t];
    }
    expect(up).toBeGreaterThan(30);
    expect(last - up).toBeLessThan(600);
    expect(memory.perch).toBeUndefined();
  });

  it("keeps to its target while somebody else is about as near, and turns to one who is much nearer", () => {
    const foes = (left: number) => scene({ bot: { x: 1300, z: 600 }, right: { x: 1600, z: 600 }, left: { x: 1300 - left, z: 600 } });
    let memory = createBotMemory3d("bot", 1, EXACT);
    let view = 0;
    const watch = (state: GameState3d) => {
      for (let i = 0; i < 14; i++) {
        const [input, next] = decide3d(world, nav, { ...state, players: state.players.map((p) => (p.id === "bot" ? { ...p, yaw: view } : p)) }, memory);
        [memory, view] = [next, input!.yaw];
      }
      return Math.abs(view);
    };
    expect(watch(foes(320))).toBeLessThan(0.1);
    expect(watch(foes(260))).toBeLessThan(0.1);
    // After its reaction time it has nearly turned round.
    expect(watch(foes(120))).toBeGreaterThan(2);
  });

  it("aims ahead of somebody who runs", () => {
    const input = settled(scene({ bot: { x: 100, z: 1150 }, foe: { x: 300, z: 1150, vz: -10 } }));
    expect(input.yaw).toBeLessThan(-0.3);
  });

  it("reloads when it is quiet and half empty", () => {
    const behind = { foe: { x: 1500, z: 100 } };
    expect(settled(scene({ bot: { x: 100, z: 1150, ammo: 2 }, ...behind })).actions & ACTION_RELOAD).toBe(ACTION_RELOAD);
    expect(settled(scene({ bot: { x: 100, z: 1150, ammo: 12 }, ...behind })).actions & ACTION_RELOAD).toBe(0);
  });

  it("runs into the zone first, whoever is near", () => {
    const at = { x: 200, z: 1140 };
    const { move } = settled(scene({ bot: at, foe: { x: 60, z: 1150 } }, 3 * ZONE_SHRINK_INTERVAL_TICKS));
    // The centre is up and to the right, the enemy to the left.
    expect((move.x * 600 - move.z * 540) / Math.hypot(600, 540)).toBeGreaterThan(0.5);
  });

  it("jumps when it notices a shot at itself, if it is one that dodges", () => {
    const dodger = { ...EXACT, dodgeChance: 1 };
    const quiet = scene({ bot: { x: 100, z: 1150 }, foe: { x: 300, z: 1150, yaw: Math.PI } }, 10);
    const shot: GameState3d = { ...quiet, tick: 11, players: quiet.players.map((p) => (p.id === "foe" ? { ...p, fireReadyAt: 19 } : p)) };
    let memory = createBotMemory3d("bot", 1, dodger);
    let jumps = 0;
    for (const state of [...Array<GameState3d>(7).fill(quiet), ...Array<GameState3d>(20).fill(shot)]) {
      const [input, next] = decide3d(world, nav, state, memory);
      memory = next;
      if (input!.actions & ACTION_JUMP) jumps++;
    }
    expect(jumps).toBe(1);
  });
});
