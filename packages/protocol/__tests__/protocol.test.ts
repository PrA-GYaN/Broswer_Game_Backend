import { describe, expect, it } from "vitest";
import {
  ALL_ACTIONS,
  Action,
  ArenaState,
  CORE_MODE,
  PROTOCOL_VERSION,
  PlayerState,
  UINT32_MAX,
  arenaJoinOptions,
  arenaJoinOptionsSchema,
  arenaStateSchema,
  helloMessageSchema,
  inputMsgSchema,
  pingMsgSchema,
  pongMsgSchema,
  protocolMismatchMessage,
  type InputMsg,
} from "../src/index.js";

const valid: InputMsg = { seq: 1, move: { x: 1, y: -1 }, aim: 0.5, actions: Action.FIRE | Action.SHIELD, viewTick: 10 };
const accepts = (msg: unknown) => inputMsgSchema.safeParse(msg).success;

describe("protocol skeleton", () => {
  it("rejects unknown fields (strict schemas, SRS §15)", () => {
    expect(helloMessageSchema.safeParse({ greeting: "hi" }).success).toBe(true);
    expect(helloMessageSchema.safeParse({ greeting: "hi", extra: 1 }).success).toBe(false);
  });
});

describe("InputMsg (S1-T09)", () => {
  it("accepts a well-formed input", () => {
    expect(inputMsgSchema.parse(valid)).toEqual(valid);
  });

  it("uses the action bits FIRE=1, DASH=2, SHIELD=4", () => {
    expect(Action).toEqual({ FIRE: 1, DASH: 2, SHIELD: 4 });
    expect(ALL_ACTIONS).toBe(7);
    for (let actions = 0; actions <= 7; actions++) expect(accepts({ ...valid, actions })).toBe(true);
  });

  it("accepts an aim of exactly -π or π (R85-01)", () => {
    expect(accepts({ ...valid, aim: Math.PI })).toBe(true);
    expect(accepts({ ...valid, aim: -Math.PI })).toBe(true);
  });

  it("accepts the uint32 limits for seq and viewTick", () => {
    expect(accepts({ ...valid, seq: 0, viewTick: 0 })).toBe(true);
    expect(accepts({ ...valid, seq: UINT32_MAX, viewTick: UINT32_MAX })).toBe(true);
  });

  it.each([
    ["an extra top-level field", { ...valid, extra: 1 }],
    ["a position field (S1-T12)", { ...valid, x: 100, y: 100 }],
    ["an hp field (S3-T09)", { ...valid, hp: 100 }],
    ["a damage field", { ...valid, damage: 100 }],
    ["a hit claim", { ...valid, hit: "session-b" }],
    ["a cooldown field", { ...valid, fireReadyAt: 0 }],
    ["a rewind field", { ...valid, rewind: 12 }],
    ["an extra field inside move", { ...valid, move: { x: 0, y: 0, z: 1 } }],
    ["aim above π", { ...valid, aim: Math.PI + 1e-9 }],
    ["aim below -π", { ...valid, aim: -4 }],
    ["aim NaN", { ...valid, aim: Number.NaN }],
    ["aim Infinity", { ...valid, aim: Number.POSITIVE_INFINITY }],
    ["a move axis above 1", { ...valid, move: { x: 2, y: 0 } }],
    ["a move axis below -1", { ...valid, move: { x: 0, y: -2 } }],
    ["a fractional move axis", { ...valid, move: { x: 0.5, y: 0 } }],
    ["an unknown action bit", { ...valid, actions: 8 }],
    ["negative actions", { ...valid, actions: -1 }],
    ["fractional actions", { ...valid, actions: 1.5 }],
    ["negative seq", { ...valid, seq: -1 }],
    ["seq above uint32", { ...valid, seq: UINT32_MAX + 1 }],
    ["fractional seq", { ...valid, seq: 1.5 }],
    ["viewTick above uint32", { ...valid, viewTick: UINT32_MAX + 1 }],
    ["negative viewTick", { ...valid, viewTick: -1 }],
    ["a string where a number belongs", { ...valid, seq: "1" }],
    ["null", null],
    ["an array", [valid]],
  ])("rejects %s", (_case, msg) => {
    expect(accepts(msg)).toBe(false);
  });

  it.each(["seq", "move", "aim", "actions", "viewTick"] as const)("rejects a message missing %s (R85-02)", (field) => {
    const msg: Partial<InputMsg> = { ...valid };
    delete msg[field];
    expect(accepts(msg)).toBe(false);
  });

  it("rejects a malformed message in well under 1 ms (R40-03-00)", () => {
    const malformed = { ...valid, aim: 99, extra: { nested: [1, 2, 3] } };
    for (let i = 0; i < 1_000; i++) inputMsgSchema.safeParse(malformed); // warm up
    const timings: number[] = [];
    const start = performance.now();
    for (let i = 0; i < 1_000; i++) {
      const t = performance.now();
      const result = inputMsgSchema.safeParse(malformed);
      timings.push(performance.now() - t);
      expect(result.success).toBe(false);
    }
    const mean = (performance.now() - start) / timings.length;
    timings.sort((a, b) => a - b);
    // Median and mean, not the maximum: a single slow call on a busy CI runner
    // is the OS scheduler, not the schema. Both are typically a few microseconds.
    expect(timings[timings.length / 2]).toBeLessThan(1);
    expect(mean).toBeLessThan(1);
  });
});

describe("ping and pong (S2-T06)", () => {
  it.each([
    ["ping", pingMsgSchema],
    ["pong", pongMsgSchema],
  ])("%s carries only a uint32 id", (_name, schema) => {
    expect(schema.parse({ id: 0 })).toEqual({ id: 0 });
    expect(schema.safeParse({ id: UINT32_MAX }).success).toBe(true);
    for (const bad of [{}, { id: -1 }, { id: 1.5 }, { id: UINT32_MAX + 1 }, { id: "1" }, { id: 1, rtt: 5 }, null, undefined]) {
      expect(schema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("arena join options (S1-T10, S1-T13)", () => {
  it("carries this client's PROTOCOL_VERSION and the mode", () => {
    expect(PROTOCOL_VERSION).toBe(3);
    expect(arenaJoinOptions()).toEqual({ protocolVersion: PROTOCOL_VERSION, mode: CORE_MODE });
    expect(arenaJoinOptions("duel")).toEqual({ protocolVersion: PROTOCOL_VERSION, mode: "duel" });
    expect(arenaJoinOptionsSchema.safeParse(arenaJoinOptions()).success).toBe(true);
  });

  it.each([
    ["a missing protocolVersion", { mode: CORE_MODE }],
    ["a missing mode", { protocolVersion: PROTOCOL_VERSION }],
    ["an extra field", { ...arenaJoinOptions(), seed: 1 }],
    ["an empty mode", { protocolVersion: PROTOCOL_VERSION, mode: "" }],
    ["a mode with spaces or capitals", { protocolVersion: PROTOCOL_VERSION, mode: "Free For All" }],
    ["a mode longer than 24 characters", { protocolVersion: PROTOCOL_VERSION, mode: "a".repeat(25) }],
  ])("rejects %s", (_case, options) => {
    expect(arenaJoinOptionsSchema.safeParse(options).success).toBe(false);
  });

  it("tells an outdated client to refresh", () => {
    expect(protocolMismatchMessage(0)).toMatch(/protocol 0, server 3.*refresh the page/);
    // Anything but a number is not echoed back.
    expect(protocolMismatchMessage("x".repeat(10_000))).toMatch(/^This game client is out of date \(no protocol version, server 3\)/);
    expect(protocolMismatchMessage(undefined)).toMatch(/no protocol version/);
  });
});

describe("arena state (S1-T08)", () => {
  const combat = {
    hp: 75,
    alive: true,
    shieldUntil: 40,
    fireReadyAt: 52,
    dashReadyAt: 132,
    shieldReadyAt: 160,
    dashTicksLeft: 3,
    dashX: Math.SQRT1_2,
    dashY: -Math.SQRT1_2,
  };

  it("starts empty at tick 0 and matches the strict Zod schema", () => {
    const state = new ArenaState();
    expect(state.toJSON()).toEqual({ serverTick: 0, mode: "", players: {} });
    expect(arenaStateSchema.safeParse(state.toJSON()).success).toBe(true);
  });

  it("serialises players by session id with exact float64 positions", () => {
    const state = new ArenaState();
    state.serverTick = 42;
    state.mode = CORE_MODE;
    const player = new PlayerState();
    player.x = 0.1 + 0.2;
    player.y = 123.456;
    player.aim = -Math.PI;
    player.lastProcessedSeq = 7;
    Object.assign(player, combat);
    state.players.set("session-a", player);
    const json = arenaStateSchema.parse(state.toJSON());
    expect(json.players["session-a"]).toEqual({ x: 0.1 + 0.2, y: 123.456, vx: 0, vy: 0, aim: -Math.PI, lastProcessedSeq: 7, ...combat });
  });

  it("rejects unknown fields and invalid values in a snapshot", () => {
    const base = { serverTick: 1, mode: CORE_MODE, players: {} };
    const player = { x: 1, y: 1, vx: 0, vy: 0, aim: 0, lastProcessedSeq: 0, ...combat };
    expect(arenaStateSchema.safeParse({ ...base, extra: true }).success).toBe(false);
    expect(arenaStateSchema.safeParse({ ...base, serverTick: -1 }).success).toBe(false);
    expect(arenaStateSchema.safeParse({ ...base, players: { a: { ...player, score: 100 } } }).success).toBe(false);
    for (const bad of [{ hp: -1 }, { hp: 12.5 }, { hp: undefined }, { alive: 1 }, { shieldUntil: -1 }, { dashTicksLeft: 256 }, { dashX: Number.NaN }]) {
      expect(arenaStateSchema.safeParse({ ...base, players: { a: { ...player, ...bad } } }).success).toBe(false);
    }
    expect(arenaStateSchema.safeParse({ ...base, players: { a: { ...player, x: Number.NaN } } }).success).toBe(false);
    expect(arenaStateSchema.safeParse({ ...base, players: { a: player } }).success).toBe(true);
  });
});
