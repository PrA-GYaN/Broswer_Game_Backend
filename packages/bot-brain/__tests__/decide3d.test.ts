/** Bots in the 3D mode (BOT-10, S8-T10): finding the way, seeing, aiming. Whole matches are in apps/bots. */
import {
  ACTION_FIRE,
  ACTION_JUMP,
  ACTION_RELOAD,
  ARENA_3D,
  GUNS_3D,
  MAX_HP,
  ZONE_SHRINK_INTERVAL_TICKS,
  addPlayer3d,
  advanceGuns3d,
  createState3d,
  createWorld3d,
  moveBody,
  shoot3d,
  spawnBody,
  startMatch3d,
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

const world = createWorld3d(ARENA_3D);
const nav = new NavMap(world);
/** No error and no delay, so a test sees only the rule it is about. */
const EXACT: BotDifficulty = { reactionTicks: [6, 6], aimError: 0, fireDelayTicks: 0, dodgeChance: 0, healthSeekHp: 50 };

function scene(places: Record<string, Partial<PlayerState3d>>, tick = 0): GameState3d {
  let state = createState3d(1);
  for (const [id, { weapon = "pistol" }] of Object.entries(places)) state = addPlayer3d(world, state, id, weapon as GunId);
  state = { ...state, players: state.players.map((p) => ({ ...p, y: 1 / 32, ...places[p.id] })) };
  state = startMatch3d(world, state);
  return updateMatch3d(world, { ...state, tick, match: { ...state.match!, pickups: [] } });
}
/** The input after the bot has watched an unchanging scene for longer than its reaction time. */
function settled(state: GameState3d, difficulty = EXACT): Input3dMsg {
  let memory = createBotMemory3d("bot", 1, difficulty);
  let input: Input3dMsg | undefined;
  for (let i = 0; i < 12; i++) [input, memory] = decide3d(world, nav, state, memory);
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

  it("covers every spot a pickup could lie on", () => {
    // Under and on the bridge are two places.
    const under = nav.placeAt({ x: 780, y: 0, z: 600 });
    const on = nav.placeAt({ x: 780, y: 120, z: 600 });
    expect([nav.places[under]!.y, nav.places[on]!.y].map(Math.round)).toEqual([0, 120]);
    // Inside a wall, outside the map and far up there is still a nearest place.
    for (const at of [{ x: 1020, y: 0, z: 200 }, { x: -500, y: 0, z: 9_000 }, { x: 800, y: 900, z: 600 }]) expect(nav.places[nav.placeAt(at)]).toBeDefined();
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

  it.each([["pistol", 300], ["smg", 280], ["sniper", 900]] as const)("allows for the drop: a perfect bot hits with the %s from %d away (S8 AC1)", (weapon, away) => {
    const state = scene({ bot: { x: 100, z: 1150, weapon }, foe: { x: 100 + away, z: 1150 } });
    const input = settled(state);
    expect(input.actions & ACTION_FIRE).toBe(ACTION_FIRE);
    // The eyes are above the middle of the target, so it looks down, but less than straight at it.
    expect(input.pitch).toBeGreaterThan(Math.atan2(-35, away));
    const { spread } = GUNS_3D[weapon];
    let hits = 0;
    for (let seed = 0; seed < 40; seed++) {
      let shot = shoot3d(world, { ...state, guns: { ...state.guns, rng: { seed } } }, "bot", 0, input).state;
      while (shot.guns.bullets.length > 0) {
        const flown = advanceGuns3d(world, shot, shot.players);
        shot = flown.state;
        if (flown.ended[0]?.targetId === "foe") hits++;
      }
    }
    expect(hits / 40).toBeGreaterThan(spread > 0.03 ? 0.6 : 0.95);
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
