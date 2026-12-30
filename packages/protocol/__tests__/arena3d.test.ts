/** The 3D mode's input, joining and state (PRO-08, S8-T08). */
import { describe, expect, it } from "vitest";
import {
  ARENA_3D_ROOM,
  ARENA_ROOM,
  Action,
  Action3d,
  Arena3dState,
  CORE_MODE,
  DEFAULT_MODE,
  Door3dState,
  FPS_MODE,
  MAP_3D_IDS,
  MAX_AIM_PITCH,
  MAX_MESSAGE_BYTES,
  PRIVATE_ARENA_3D_ROOM,
  PRIVATE_ARENA_ROOM,
  Player3dState,
  arena3dJoinOptionsSchema,
  arena3dStateSchema,
  arenaJoinOptions,
  arenaJoinOptionsSchema,
  input3dMsgSchema,
  modeOfRoom,
  private3dHostOptionsSchema,
  private3dJoinOptionsSchema,
  privateHostOptions,
  privateHostOptionsSchema,
  privateJoinOptions,
  roomsOf,
  shots3dMsgSchema,
} from "../src/index.js";

const input = { seq: 1, move: { x: 0.6, z: -0.8 }, yaw: 1, pitch: -0.5, actions: 0, viewTick: 5 };

describe("the 3D input", () => {
  it("takes any direction, the whole range of aim, and all five actions together", () => {
    expect(input3dMsgSchema.parse(input)).toEqual(input);
    const extreme = { seq: 0xffffffff, move: { x: -1, z: 1 }, yaw: -Math.PI, pitch: MAX_AIM_PITCH, actions: Action3d.FIRE | Action3d.RELOAD | Action3d.JUMP | Action3d.USE | Action3d.SCOPE, viewTick: 0xffffffff };
    expect(input3dMsgSchema.safeParse(extreme).success).toBe(true);
    expect(JSON.stringify(extreme).length).toBeLessThan(MAX_MESSAGE_BYTES);
  });

  it.each([
    ["a dash", { actions: Action.DASH }],
    ["a shield", { actions: Action.SHIELD }],
    ["a dash hidden among allowed actions", { actions: Action3d.FIRE | Action.DASH | Action3d.JUMP }],
    ["an unknown action", { actions: 128 }],
    ["a viewTick between two ticks", { viewTick: 1.5 }],
    ["a negative viewTick", { viewTick: -1 }],
    ["no viewTick", { viewTick: undefined }],
    ["looking further up than straight up", { pitch: 1.6 }],
    ["looking further round than half a turn", { yaw: 3.2 }],
    ["a move that is too long", { move: { x: 1.01, z: 0 } }],
    ["a move upwards", { move: { x: 0, y: 1, z: 0 } }],
    ["a position", { x: 100 }],
    ["Classic's aim", { aim: 1 }],
    ["not a number", { yaw: NaN }],
    ["infinity", { pitch: Infinity }],
  ])("refuses %s", (_, change) => {
    expect(input3dMsgSchema.safeParse({ ...input, ...change }).success).toBe(false);
  });
});

describe("joining a 3D room", () => {
  it("is offered first, and has rooms of its own", () => {
    expect(DEFAULT_MODE).toBe(FPS_MODE);
    expect(roomsOf(FPS_MODE)).toEqual({ public: ARENA_3D_ROOM, private: PRIVATE_ARENA_3D_ROOM });
    expect(roomsOf(CORE_MODE)).toEqual({ public: ARENA_ROOM, private: PRIVATE_ARENA_ROOM });
    for (const mode of [CORE_MODE, FPS_MODE]) for (const name of Object.values(roomsOf(mode))) expect(modeOfRoom(name)).toBe(mode);
  });

  it("takes the options that the builders make, with a gun or without a choice", () => {
    expect(arena3dJoinOptionsSchema.safeParse(arenaJoinOptions(FPS_MODE)).success).toBe(true);
    expect(arena3dJoinOptionsSchema.safeParse(arenaJoinOptions(FPS_MODE, "sniper")).success).toBe(true);
    expect(private3dHostOptionsSchema.safeParse(privateHostOptions(true, FPS_MODE, "smg")).success).toBe(true);
    expect(private3dJoinOptionsSchema.safeParse(privateJoinOptions("ABC234", "smg")).success).toBe(true);
  });

  it("lets the host of a private room pick a map that exists, and nobody else (S10-T04)", () => {
    for (const map of MAP_3D_IDS) expect(private3dHostOptionsSchema.parse(privateHostOptions(true, FPS_MODE, "smg", map)).map).toBe(map);
    expect(private3dHostOptionsSchema.safeParse({ ...privateHostOptions(true, FPS_MODE), map: "ascent" }).success).toBe(false);
    expect(arena3dJoinOptionsSchema.safeParse({ ...arenaJoinOptions(FPS_MODE), map: "citadel-01" }).success).toBe(false);
    expect(private3dJoinOptionsSchema.safeParse({ ...privateJoinOptions("ABC234"), map: "citadel-01" }).success).toBe(false);
    expect(privateHostOptionsSchema.safeParse(privateHostOptions(true, CORE_MODE, "smg", "citadel-01")).success).toBe(false);
  });

  it("refuses the laser and other modes, as Classic refuses this one", () => {
    expect(arena3dJoinOptionsSchema.safeParse(arenaJoinOptions(FPS_MODE, "laser")).success).toBe(false);
    expect(private3dJoinOptionsSchema.safeParse(privateJoinOptions("ABC234", "laser")).success).toBe(false);
    for (const mode of [CORE_MODE, "fps2", "e2e-fps", "fps-"]) expect(arena3dJoinOptionsSchema.safeParse(arenaJoinOptions(mode)).success).toBe(false);
    expect(arenaJoinOptionsSchema.safeParse(arenaJoinOptions(FPS_MODE)).success).toBe(false);
  });
});

describe("the 3D state", () => {
  it("has the shape of its Zod schema", () => {
    const state = new Arena3dState();
    state.mode = FPS_MODE;
    state.players.set("a", new Player3dState());
    state.doors.set("foundry", new Door3dState());
    expect(arena3dStateSchema.parse(state.toJSON()).doors).toEqual({ foundry: { open: true, changedAt: 0 } });
    expect(arena3dStateSchema.parse(state.toJSON()).players["a"]).toMatchObject({ x: 0, y: 0, z: 0, pitch: 0, weapon: "pistol" });
  });
});

describe("the shots of a tick", () => {
  const end = { x: 1, y: 2, z: 3, hit: "player", targetId: "b", part: "head", through: null };
  const shot = { id: 1, tick: 9, shooterId: "a", weapon: "pistol", from: { x: 0, y: 80, z: 0 }, ends: [end] };
  const valid = (change: object) => shots3dMsgSchema.safeParse([{ ...shot, ...change }]).success;

  it("say where each pellet ended, and what it hit", () => {
    expect(shots3dMsgSchema.parse([shot])).toEqual([shot]);
    expect(valid({ ends: Array(8).fill({ ...end, hit: "solid", targetId: null, part: null, through: { x: 1, y: 2, z: 3 } }) })).toBe(true);
    expect(shots3dMsgSchema.safeParse([]).success).toBe(false);
    for (const bad of [{ ends: [] }, { ends: Array(9).fill(end) }, { ends: [{ ...end, part: "arm" }] }, { ends: [{ ...end, damage: 5 }] }, { weapon: "laser" }, { from: { x: 0, y: NaN, z: 0 } }]) expect(valid(bad)).toBe(false);
  });
});
