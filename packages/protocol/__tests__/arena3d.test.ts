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
  FPS_MODE,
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
  privateJoinOptions,
  roomsOf,
} from "../src/index.js";

const input = { seq: 1, move: { x: 0.6, z: -0.8 }, yaw: 1, pitch: -0.5, actions: 0 };

describe("the 3D input", () => {
  it("takes any direction, the whole range of aim, and FIRE, RELOAD and JUMP together", () => {
    expect(input3dMsgSchema.parse(input)).toEqual(input);
    const extreme = { seq: 0xffffffff, move: { x: -1, z: 1 }, yaw: -Math.PI, pitch: MAX_AIM_PITCH, actions: Action3d.FIRE | Action3d.RELOAD | Action3d.JUMP };
    expect(input3dMsgSchema.safeParse(extreme).success).toBe(true);
    expect(JSON.stringify(extreme).length).toBeLessThan(MAX_MESSAGE_BYTES);
  });

  it.each([
    ["a dash", { actions: Action.DASH }],
    ["a shield", { actions: Action.SHIELD }],
    ["a dash hidden among allowed actions", { actions: Action3d.FIRE | Action.DASH | Action3d.JUMP }],
    ["an unknown action", { actions: 32 }],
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
    expect(arena3dStateSchema.parse(state.toJSON()).players["a"]).toMatchObject({ x: 0, y: 0, z: 0, pitch: 0, weapon: "pistol" });
  });
});
