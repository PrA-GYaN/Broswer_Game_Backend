/**
 * Arena room integration tests (S1-T10 to S1-T14) with @colyseus/testing.
 *
 * Real SDK clients join over HTTP matchmaking and WebSockets, against rooms
 * registered by app.ts's defineRooms (so filterBy is the production one), with
 * Colyseus' in-memory presence and driver instead of Redis.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { CloseCode, Server, matchMaker } from "@colyseus/core";
import { ColyseusTestServer } from "@colyseus/testing";
import { ARENA_HEIGHT, ARENA_WIDTH, DASH_COOLDOWN_TICKS, DASH_TICKS, MAX_HP, PLAYER_SPEED, SHIELD_TICKS, TICK_MS } from "@pragyan0000/arena-game-core";
import {
  ARENA_ROOM,
  Action,
  CORE_MODE,
  INPUT_MESSAGE,
  PRIVATE_ARENA_ROOM,
  PROTOCOL_MISMATCH_CODE,
  PROTOCOL_VERSION,
  arenaJoinOptions,
  arenaStateSchema,
  privateHostOptions,
} from "@pragyan0000/arena-protocol";
import * as Sentry from "@sentry/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTransport, defineRooms } from "../src/app.js";
import { createLogger, setRootLogger } from "../src/logger.js";
import { ArenaMatchRoom, INVALID_JOIN_OPTIONS_CODE, MAX_INPUTS_PER_TICK, MAX_PLAYERS, PATCH_MS } from "../src/rooms/ArenaMatchRoom.js";
import { tokenFor, useTestAccess } from "./access-helpers.js";
import { ProbeArenaRoom, block, input } from "./helpers.js";

/** An arena room whose tick throws, to check tick errors reach Sentry with the release. */
class BrokenArenaRoom extends ArenaMatchRoom {
  protected override tick(): void {
    throw new Error("tick failed");
  }
}

interface LogLine {
  level: string;
  msg: string;
  [field: string]: unknown;
}

const logs: LogLine[] = [];
const sentryEvents: Sentry.ErrorEvent[] = [];
const RELEASE = "0123456789abcdef0123456789abcdef01234567";

let colyseus: ColyseusTestServer;

beforeAll(async () => {
  useTestAccess();
  setRootLogger(createLogger({ level: "info", release: RELEASE }, { write: (line: string) => void logs.push(JSON.parse(line)) }));
  const server = new Server({ greet: false, transport: createTransport() });
  defineRooms(server);
  server.define("arena-probe", ProbeArenaRoom).filterBy(["mode"]);
  server.define("arena-broken", BrokenArenaRoom).filterBy(["mode"]);
  // Not boot(server, port): with a Server instance, boot() ignores the port and
  // always uses 2568, which room.integration.test.ts (running in parallel) holds.
  await server.listen(2569);
  colyseus = new ColyseusTestServer(server);
  Sentry.init({
    dsn: "https://public@o0.ingest.sentry.io/0",
    release: RELEASE,
    defaultIntegrations: false,
    beforeSend: (event) => {
      sentryEvents.push(event);
      return null;
    },
  });
});
beforeEach(() => {
  logs.length = 0;
  sentryEvents.length = 0;
});
afterEach(async () => colyseus.cleanup());
afterAll(async () => {
  await colyseus.shutdown();
  await Sentry.close();
});

async function join(options: object = arenaJoinOptions(), roomName = ARENA_ROOM, userId?: string) {
  colyseus.sdk.auth.token = await tokenFor(userId);
  return colyseus.sdk.joinOrCreate(roomName, options);
}

describe("arena room timing (S1-T11)", () => {
  it("runs the simulation once per 33.3 ms tick: 30 ticks per second", { timeout: 10_000 }, async () => {
    const room = await colyseus.createRoom<ArenaMatchRoom>(ARENA_ROOM, { mode: CORE_MODE });
    const startTick = room.state.serverTick;
    const start = performance.now();
    await sleep(1_500);
    const ticks = room.state.serverTick - startTick;
    const expected = (performance.now() - start) / TICK_MS;
    expect(Math.abs(ticks - expected)).toBeLessThanOrEqual(2);
  });

  it("keeps the 30 Hz cadence after a pause longer than one tick (R85-04)", { timeout: 10_000 }, async () => {
    const room = await colyseus.createRoom<ArenaMatchRoom>(ARENA_ROOM, { mode: CORE_MODE });
    await sleep(100);
    const startTick = room.state.serverTick;
    const start = performance.now();
    block(120); // over 3 ticks with the event loop stuck
    await sleep(900);
    const ticks = room.state.serverTick - startTick;
    const expected = (performance.now() - start) / TICK_MS;
    // The missed ticks are caught up rather than lost.
    expect(Math.abs(ticks - expected)).toBeLessThanOrEqual(2);
  });

  it("sends patches at 20 Hz, each carrying a newer serverTick", { timeout: 10_000 }, async () => {
    expect(PATCH_MS).toBe(50);
    const client = await join();
    await client.waitForInitialState();
    const seen: number[] = [];
    client.onStateChange((state) => {
      seen.push((state as { serverTick: number }).serverTick);
    });
    const start = performance.now();
    await sleep(1_500);
    const patchesPerSecond = (seen.length * 1000) / (performance.now() - start);
    expect(patchesPerSecond).toBeGreaterThanOrEqual(17);
    expect(patchesPerSecond).toBeLessThanOrEqual(21);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThan(seen[i - 1]!);
    // The decoded state matches the protocol's strict schema.
    expect(arenaStateSchema.safeParse(client.state.toJSON()).success).toBe(true);
  });
});

describe("combat over the network (S3)", () => {
  it("sends every client the combat state, in the shape of the protocol", async () => {
    const [a, b] = [await join(arenaJoinOptions(), "arena-probe"), await join(arenaJoinOptions(), "arena-probe")];
    await b.waitForInitialState();
    const seenByB = () => arenaStateSchema.parse(b.state.toJSON()).players[a.sessionId];
    await expect.poll(() => seenByB()?.hp).toBe(MAX_HP);
    expect(seenByB()).toMatchObject({ alive: true, shieldUntil: 0, dashTicksLeft: 0 });
    a.send(INPUT_MESSAGE, input(1, 1, { actions: Action.DASH | Action.SHIELD }));
    await expect.poll(() => seenByB()?.dashTicksLeft).toBe(DASH_TICKS - 1);
    const { shieldUntil, dashReadyAt, dashX, dashY, fireReadyAt } = seenByB()!;
    expect(dashReadyAt - shieldUntil).toBe(DASH_COOLDOWN_TICKS - SHIELD_TICKS); // both count from the same tick
    expect({ dashX, dashY, fireReadyAt }).toEqual({ dashX: 1, dashY: 0, fireReadyAt: 0 });
  });
});

describe("server authority (S1-T12)", () => {
  async function joinProbe() {
    const client = await join(arenaJoinOptions(), "arena-probe");
    await client.waitForInitialState();
    const room = colyseus.getRoomById<ProbeArenaRoom>(client.roomId);
    const player = room.state.players.get(client.sessionId)!;
    // Move away from the nearer side wall so the wall never stops the player.
    const direction: 1 | -1 = player.x < ARENA_WIDTH / 2 ? 1 : -1;
    return { client, room, player, direction };
  }

  it("spawns the player inside the arena and moves them only by applying InputMsg", async () => {
    const { client, room, player, direction } = await joinProbe();
    expect(player.x).toBeGreaterThan(0);
    expect(player.x).toBeLessThan(ARENA_WIDTH);
    expect(player.y).toBeLessThan(ARENA_HEIGHT);
    const x0 = player.x;
    await sleep(150);
    expect(player.x).toBe(x0); // no input, no movement

    client.send(INPUT_MESSAGE, input(1, direction));
    await expect.poll(() => player.lastProcessedSeq).toBe(1);
    // One input moved the player exactly one tick; later ticks without input left them there.
    expect(player.x).toBe(x0 + direction * PLAYER_SPEED);
    expect(room.applied).toEqual([1]);
  });

  it("queues inputs sent faster than the tick rate and applies them in order, at most 2 per tick (S2-T02)", async () => {
    const { client, room, player, direction } = await joinProbe();
    const x0 = player.x;
    for (let seq = 1; seq <= 5; seq++) client.send(INPUT_MESSAGE, input(seq, direction));
    await expect.poll(() => player.lastProcessedSeq).toBe(5);
    // Each entry is the highest seq applied after one tick.
    let previous = 0;
    for (const seq of room.applied) {
      expect(seq - previous).toBeGreaterThanOrEqual(1);
      expect(seq - previous).toBeLessThanOrEqual(MAX_INPUTS_PER_TICK);
      previous = seq;
    }
    expect(previous).toBe(5);
    expect(player.x).toBeCloseTo(x0 + direction * 5 * PLAYER_SPEED, 9);
  });

  it.each([
    ["a position field", input(1, 1, { x: 100, y: 100 })],
    ["an out-of-range aim", input(1, 1, { aim: 4 })],
    ["a missing field", { seq: 1, move: { x: 1, y: 0 }, aim: 0, actions: 0 }],
  ])("rejects an InputMsg with %s: the client is disconnected and nothing is applied", async (_case, message) => {
    const { client, room } = await joinProbe();
    const left = new Promise<number>((resolve) => client.onLeave(resolve));
    client.send(INPUT_MESSAGE, message);
    await expect(left).resolves.toBe(CloseCode.WITH_ERROR);
    await sleep(100);
    expect(room.applied).toEqual([]);
  });

  it("has no message that sets a position: an unknown message type disconnects the client", async () => {
    const { client, room } = await joinProbe();
    const left = new Promise<number>((resolve) => client.onLeave(resolve));
    client.send("setPosition", { x: 0, y: 0 });
    await expect(left).resolves.toBe(CloseCode.WITH_ERROR);
    expect(room.applied).toEqual([]);
  });
});

describe("protocol version check at join (S1-T10)", () => {
  it.each([
    ["an older version", { ...arenaJoinOptions(), protocolVersion: PROTOCOL_VERSION - 1 }],
    ["a newer version", { ...arenaJoinOptions(), protocolVersion: PROTOCOL_VERSION + 1 }],
    ["no version at all", { mode: CORE_MODE }],
  ])("tells a client with %s to refresh and creates no room", async (_case, options) => {
    await expect(join(options)).rejects.toMatchObject({ code: PROTOCOL_MISMATCH_CODE, message: expect.stringMatching(/refresh the page/) });
    expect(await matchMaker.query({ name: ARENA_ROOM })).toEqual([]);
    expect(logs).toContainEqual(expect.objectContaining({ msg: "arena join refused", code: PROTOCOL_MISMATCH_CODE }));
  });

  it("does not admit a mismatched client to an existing room", async () => {
    const first = await join();
    await expect(join({ ...arenaJoinOptions(), protocolVersion: 0 })).rejects.toMatchObject({ code: PROTOCOL_MISMATCH_CODE });
    expect(colyseus.getRoomById(first.roomId).clients).toHaveLength(1);
  });

  it("rejects valid versions with bad options (an invalid mode or an extra field)", async () => {
    await expect(join({ ...arenaJoinOptions(), mode: "Not A Mode" })).rejects.toMatchObject({ code: INVALID_JOIN_OPTIONS_CODE });
    await expect(join({ ...arenaJoinOptions(), seed: 1 })).rejects.toMatchObject({ code: INVALID_JOIN_OPTIONS_CODE });
    expect(await matchMaker.query({ name: ARENA_ROOM })).toEqual([]);
  });
});

describe("the hidden 3D mode (Sprint 8)", () => {
  it("can't be created, joined or matched by a client through any room, and creates none", async () => {
    const refused = { code: INVALID_JOIN_OPTIONS_CODE };
    const classic = await join();
    colyseus.sdk.auth.token = await tokenFor();
    await expect(join(arenaJoinOptions("fps"))).rejects.toMatchObject(refused);
    await expect(colyseus.sdk.create(ARENA_ROOM, arenaJoinOptions("fps"))).rejects.toMatchObject(refused);
    await expect(colyseus.sdk.join(ARENA_ROOM, arenaJoinOptions("fps"))).rejects.toMatchObject(refused);
    await expect(colyseus.sdk.joinById(classic.roomId, arenaJoinOptions("fps"))).rejects.toMatchObject(refused);
    for (const bots of [true, false]) await expect(colyseus.sdk.create(PRIVATE_ARENA_ROOM, privateHostOptions(bots, "fps"))).rejects.toMatchObject(refused);
    for (const room of ["fps", "arena-fps"]) await expect(colyseus.sdk.joinOrCreate(room, arenaJoinOptions("fps"))).rejects.toThrow();
    expect((await matchMaker.query({})).map((room) => room.roomId)).toEqual([classic.roomId]);
  });

  it("isn't played by a Classic room either, whoever makes it", async () => {
    await expect(matchMaker.createRoom(ARENA_ROOM, { mode: "fps" })).rejects.toMatchObject({ code: INVALID_JOIN_OPTIONS_CODE });
  });
});

describe("matchmaking by mode (S1-T13)", () => {
  it("puts clients with the same mode in the same room and keeps different modes apart", async () => {
    const a = await join(arenaJoinOptions(CORE_MODE));
    const b = await join(arenaJoinOptions(CORE_MODE));
    const c = await join(arenaJoinOptions("e2e-duel"));
    expect(b.roomId).toBe(a.roomId);
    expect(c.roomId).not.toBe(a.roomId);
    expect(colyseus.getRoomById<ArenaMatchRoom>(a.roomId).state.mode).toBe(CORE_MODE);
    expect(colyseus.getRoomById<ArenaMatchRoom>(c.roomId).state.mode).toBe("e2e-duel");
    expect(colyseus.getRoomById(a.roomId).clients).toHaveLength(2);
  });

  it(`admits at most ${MAX_PLAYERS} players per room`, async () => {
    const clients = [];
    for (let i = 0; i < MAX_PLAYERS + 1; i++) clients.push(await join());
    const rooms = new Set(clients.map((c) => c.roomId));
    expect(rooms.size).toBe(2);
    expect(colyseus.getRoomById(clients[0]!.roomId).clients).toHaveLength(MAX_PLAYERS);
  });
});

describe("structured logs and Sentry (S1-T14)", () => {
  it("logs room and player lifecycle as JSON carrying roomId, a null matchId before the match starts, and the userId of the token", async () => {
    const client = await join(arenaJoinOptions(), ARENA_ROOM, "user-logged");
    await client.leave();
    await expect.poll(() => logs.map((l) => l.msg)).toContain("player left");
    const tags = { service: "game-server", release: RELEASE, roomName: ARENA_ROOM, roomId: client.roomId, matchId: null };
    expect(logs).toContainEqual(expect.objectContaining({ ...tags, level: "info", msg: "arena room created", mode: CORE_MODE }));
    expect(logs).toContainEqual(expect.objectContaining({ ...tags, msg: "player joined", sessionId: client.sessionId, userId: "user-logged" }));
    expect(logs).toContainEqual(expect.objectContaining({ ...tags, msg: "player left", sessionId: client.sessionId, userId: "user-logged" }));
    for (const line of logs) expect(typeof line.time).toBe("string");
  });

  it("reports a tick error to Sentry with the release (git SHA) and the room, and logs it", async () => {
    const room = await colyseus.createRoom("arena-broken", { mode: CORE_MODE });
    await expect.poll(() => sentryEvents.length).toBeGreaterThan(0);
    const [event] = sentryEvents;
    expect(event?.release).toBe(RELEASE);
    expect(event?.tags).toMatchObject({ roomName: "arena-broken", roomId: room.roomId, roomMethod: "setFixedTimestep" });
    expect(event?.exception?.values?.[0]).toMatchObject({ value: "tick failed" });
    expect(logs).toContainEqual(expect.objectContaining({ level: "error", roomId: room.roomId, roomMethod: "setFixedTimestep" }));
  });
});
