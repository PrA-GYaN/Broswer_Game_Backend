/** The 3D mode over real sockets (S8-T08, S8-T11): both kinds of room, keeping the modes apart, maps, shots, and coming back. */
import {
  ARENA_3D_ROOM,
  ARENA_ROOM,
  Action3d,
  CORE_MODE,
  DEFAULT_MODE,
  FPS_MODE,
  INPUT_MESSAGE,
  MAX_MESSAGE_BYTES,
  PRIVATE_ARENA_3D_ROOM,
  PRIVATE_ARENA_ROOM,
  SHOTS_MESSAGE,
  arena3dStateSchema,
  arenaJoinOptions,
  gunSchema,
  privateHostOptions,
  privateJoinOptions,
  roomsOf,
  shots3dMsgSchema,
  type Input3dMsg,
  type MatchPhase,
  type Shot3dMsg,
} from "@pragyan0000/arena-protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { tokenFor } from "./access-helpers.js";
import type { TestClient } from "./helpers.js";
import { answerPings, matchServer } from "./match-server.js";

const server = matchServer(2575, []);
beforeAll(server.start);
afterEach(server.cleanup);
afterAll(server.stop);

const seen = (client: TestClient) => arena3dStateSchema.parse((client.state as { toJSON(): unknown }).toJSON());
const until = (client: TestClient, phase: MatchPhase, timeout = 15_000) => expect.poll(() => seen(client).phase, { timeout, interval: 20 }).toBe(phase);
async function enter(join: () => Promise<TestClient>): Promise<TestClient> {
  server.sdk.auth.token = await tokenFor();
  const client = await join();
  answerPings(client);
  await client.waitForInitialState();
  return client;
}
const input = (seq: number, extra: Partial<Input3dMsg> = {}): Input3dMsg => ({ seq, move: { x: 0, z: 0 }, yaw: 0, pitch: 0, actions: 0, viewTick: 0, ...extra });
function shotsSeenBy(client: TestClient) {
  const shots: Shot3dMsg[] = [];
  client.onMessage(SHOTS_MESSAGE, (message: unknown) => shots.push(...shots3dMsgSchema.parse(message)));
  return shots;
}

describe("the two modes", () => {
  it("have rooms of their own: each refuses the other's options, in public and in private", async () => {
    server.sdk.auth.token = await tokenFor();
    const refused = { code: 400 };
    for (const [mine, other] of [[FPS_MODE, CORE_MODE], [CORE_MODE, FPS_MODE]] as const) {
      await expect(server.sdk.joinOrCreate(roomsOf(mine).public, arenaJoinOptions(other))).rejects.toMatchObject(refused);
      await expect(server.sdk.create(roomsOf(mine).private, privateHostOptions(true, other))).rejects.toMatchObject(refused);
    }
    await expect(server.sdk.joinOrCreate(ARENA_3D_ROOM, arenaJoinOptions(FPS_MODE, "laser"))).rejects.toMatchObject(refused);
    await expect(server.sdk.joinOrCreate(ARENA_3D_ROOM, { ...arenaJoinOptions(FPS_MODE), protocolVersion: 7 })).rejects.toMatchObject({ code: 426 });

    const classic = await enter(() => server.sdk.joinOrCreate(ARENA_ROOM, arenaJoinOptions(CORE_MODE)));
    const [a, b] = [await enter(() => server.sdk.joinOrCreate(ARENA_3D_ROOM, arenaJoinOptions(DEFAULT_MODE, "smg"))), await enter(() => server.sdk.joinOrCreate(ARENA_3D_ROOM, arenaJoinOptions(DEFAULT_MODE)))];
    expect(b.roomId).toBe(a.roomId);
    expect(classic.roomId).not.toBe(a.roomId);
    expect(seen(a).mode).toBe(FPS_MODE);
    await expect.poll(() => seen(a).players).toMatchObject({ [a.sessionId]: { weapon: "smg" }, [b.sessionId]: { weapon: "pistol" } });
  });
});

describe("a private 3D room", () => {
  it("lets in who has its code and nobody else, and is not found by matchmaking", async () => {
    const host = await enter(() => server.sdk.create(PRIVATE_ARENA_3D_ROOM, privateHostOptions(false, FPS_MODE, "sniper")));
    const { roomCode } = seen(host);
    expect(roomCode).toMatch(/^[A-Z0-9]{6}$/);
    server.sdk.auth.token = await tokenFor();
    await expect(server.sdk.joinById(host.roomId, privateJoinOptions(roomCode === "ABC234" ? "ABC235" : "ABC234"))).rejects.toThrow("code");
    await expect(server.sdk.joinById(host.roomId, privateJoinOptions(roomCode, "laser"))).rejects.toMatchObject({ code: 400 });
    await expect(server.sdk.join(PRIVATE_ARENA_ROOM, privateJoinOptions(roomCode))).rejects.toThrow();
    const guest = await enter(() => server.sdk.joinById(host.roomId, privateJoinOptions(roomCode, "shotgun")));
    expect(seen(guest).players[guest.sessionId]).toMatchObject({ weapon: "shotgun", bot: false });
    const stranger = await enter(() => server.sdk.joinOrCreate(ARENA_3D_ROOM, arenaJoinOptions(FPS_MODE)));
    expect(stranger.roomId).not.toBe(host.roomId);
  });
});

describe("the map of a room (S10-T04, S10 AC8)", () => {
  it("is the one the host of a private room has picked, and nobody else can ask for one", async () => {
    for (const map of ["citadel-01", "arena-3d-01"] as const) {
      const host = await enter(() => server.sdk.create(PRIVATE_ARENA_3D_ROOM, privateHostOptions(false, FPS_MODE, "smg", map)));
      expect(seen(host)).toMatchObject({ mapId: map, doors: map === "citadel-01" ? { foundry: { open: true }, chapel: { open: true } } : {} });
    }
    server.sdk.auth.token = await tokenFor();
    await expect(server.sdk.joinOrCreate(ARENA_3D_ROOM, { ...arenaJoinOptions(FPS_MODE), map: "citadel-01" })).rejects.toMatchObject({ code: 400 });
    await expect(server.sdk.create(PRIVATE_ARENA_3D_ROOM, { ...privateHostOptions(false, FPS_MODE), map: "nowhere" })).rejects.toMatchObject({ code: 400 });
  });
});

describe("limits (S9-T03)", () => {
  it("remove a client that sends an oversized message, and nobody else", async () => {
    const mode = "fps-e2e-size";
    const [cheat, other] = [await enter(() => server.sdk.joinOrCreate(ARENA_3D_ROOM, arenaJoinOptions(mode))), await enter(() => server.sdk.joinOrCreate(ARENA_3D_ROOM, arenaJoinOptions(mode)))];
    cheat.reconnection.enabled = false;
    cheat.send(INPUT_MESSAGE, { ...input(1), padding: "x".repeat(MAX_MESSAGE_BYTES) });
    await expect.poll(() => server.roomOf(other).clients.length).toBe(1);
    expect(server.roomOf(other).clients[0]!.sessionId).toBe(other.sessionId);
  });
});

describe("a 3D match over the network", () => {
  it("of one guest and five bots with all guns: moving, shooting, and coming back after a lost connection", { timeout: 40_000 }, async () => {
    const a = await enter(() => server.sdk.joinOrCreate(ARENA_3D_ROOM, arenaJoinOptions(FPS_MODE, "shotgun")));
    const shots = shotsSeenBy(a);
    await until(a, "playing");
    const others = Object.values(seen(a).players).filter((p) => p.bot);
    expect(others).toHaveLength(5);
    expect(new Set(others.map((p) => p.weapon))).toEqual(new Set(gunSchema.options));

    const me = () => seen(a).players[a.sessionId]!;
    const before = me();
    a.send(INPUT_MESSAGE, input(1, { move: { x: 0, z: before.z < 600 ? 1 : -1 }, yaw: 1, pitch: 0.3, actions: Action3d.JUMP | Action3d.FIRE }));
    await expect.poll(() => me().lastProcessedSeq).toBe(1);
    expect(me()).toMatchObject({ yaw: 1, pitch: 0.3 });
    expect(Math.abs(me().z - before.z)).toBeGreaterThan(5);
    await expect.poll(() => shots.find((shot) => shot.shooterId === a.sessionId)?.ends.length).toBe(8);

    server.cutConnection(a);
    await expect.poll(() => server.roomOf(a).clients.length).toBe(0);
    const back: TestClient = await server.sdk.reconnect(a.reconnectionToken);
    answerPings(back);
    await back.waitForInitialState();
    expect(back.sessionId).toBe(a.sessionId);
    expect(seen(back).players[back.sessionId]).toMatchObject({ weapon: "shotgun", bot: false });
  });
});
