/**
 * Connection handling over real sockets (S2-T06 to S2-T10, S2-T13): ping and
 * pong, validation, size and rate limits, kicks and reconnection. The server
 * uses app.ts's transport and rooms, so the limits are the production ones.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { CloseCode, Protocol, Server } from "@colyseus/core";
import { ColyseusSDK } from "@colyseus/sdk";
import { ColyseusTestServer } from "@colyseus/testing";
import { ARENA_WIDTH, PLAYER_SPEED } from "@pragyan0000/arena-game-core";
import {
  HELLO_ROOM,
  INPUT_MESSAGE,
  MAX_MESSAGES_PER_SECOND,
  MAX_MESSAGE_BYTES,
  PING_MESSAGE,
  PONG_MESSAGE,
  RECONNECTION_WINDOW_S,
  arenaJoinOptions,
  pingMsgSchema,
} from "@pragyan0000/arena-protocol";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTransport, defineRooms } from "../src/app.js";
import { createLogger, setRootLogger } from "../src/logger.js";
import { MAX_PLAYERS } from "../src/rooms/ArenaMatchRoom.js";
import { ProbeArenaRoom, block, input, rawSocket, startProxy, watchRejections, type TestClient } from "./helpers.js";

const logs: Array<Record<string, unknown>> = [];
let colyseus: ColyseusTestServer;
let proxy: Awaited<ReturnType<typeof startProxy>>;
/** Connects through the proxy. */
let sdk: ColyseusSDK;

beforeAll(async () => {
  setRootLogger(createLogger({}, { write: (line: string) => void logs.push(JSON.parse(line)) }));
  const server = new Server({ greet: false, transport: createTransport() });
  defineRooms(server);
  server.define("arena-probe", ProbeArenaRoom).filterBy(["mode"]);
  await server.listen(2570); // 2568 and 2569 are taken by the other integration files
  colyseus = new ColyseusTestServer(server);
  proxy = await startProxy(2570);
  sdk = new ColyseusSDK(`ws://127.0.0.1:${proxy.port}`);
});
beforeEach(() => void (logs.length = 0));
afterEach(async () => colyseus.cleanup());
afterAll(async () => {
  proxy.close();
  await colyseus.shutdown();
});

/** Joins the probe room and answers pings, as a real client does. */
async function join({ pongs = true } = {}) {
  const client: TestClient = await sdk.joinOrCreate("arena-probe", arenaJoinOptions());
  client.onMessage(PING_MESSAGE, ({ id }: { id: number }) => {
    if (pongs) client.send(PONG_MESSAGE, { id });
  });
  await client.waitForInitialState();
  const room = colyseus.getRoomById<ProbeArenaRoom>(client.roomId);
  const player = room.state.players.get(client.sessionId)!;
  const direction: 1 | -1 = player.x < ARENA_WIDTH / 2 ? 1 : -1;
  return { client, room, player, direction };
}

/** Breaks a client's connection. The SDK is told not to reconnect by itself: the tests do it. */
function cutConnection(client: TestClient): void {
  client.reconnection.enabled = false;
  proxy.cut(client.sessionId);
}

const closed = (client: TestClient) => new Promise<number>((resolve) => client.onLeave((code) => resolve(code)));
const playersSeenBy = (client: TestClient) => Object.keys((client.state as { toJSON(): { players: object } }).toJSON().players);
const kickLogs = () => logs.filter((l) => l.msg === "client kicked");

/** An input frame padded to exactly `bytes`: the padding is an unknown field, so only its size can be valid. */
function frameOfSize(bytes: number): Uint8Array {
  const frame = new Uint8Array(bytes).fill(0xc0);
  frame.set([Protocol.ROOM_DATA, 0xa5, ...Buffer.from("input")]);
  return frame;
}

describe("ping and pong (S2-T06)", () => {
  it("pings every second and keeps a smoothed RTT per player, with none for a player who never answers", { timeout: 10_000 }, async () => {
    const a = await join();
    const b = await join({ pongs: false });
    expect(a.room.smoothedRtt(a.client.sessionId)).toBeUndefined();
    const pings: unknown[] = [];
    a.client.onMessage(PING_MESSAGE, (ping: unknown) => pings.push(ping));
    await sleep(3_300);
    expect(pings.length).toBeGreaterThanOrEqual(3);
    expect(pings.length).toBeLessThanOrEqual(4);
    for (const ping of pings) expect(pingMsgSchema.safeParse(ping).success).toBe(true);
    const rtt = a.room.smoothedRtt(a.client.sessionId)!;
    expect(rtt).toBeGreaterThan(0);
    expect(rtt).toBeLessThan(500);
    expect(a.room.smoothedRtt(b.client.sessionId)).toBeUndefined();
  });

  it("ignores a pong nobody asked for, without a kick (R85-07)", async () => {
    const { client, room } = await join();
    client.send(PONG_MESSAGE, { id: 4_000_000 });
    await sleep(150);
    expect(room.smoothedRtt(client.sessionId)).toBeUndefined();
    expect(room.clients).toHaveLength(1);
  });
});

describe("message validation (S2-T07)", () => {
  it.each<[string, (client: TestClient) => void]>([
    ["an unknown field", (c) => c.send(INPUT_MESSAGE, input(1, 1, { x: 100 }))],
    ["an out-of-range value", (c) => c.send(INPUT_MESSAGE, input(1, 1, { aim: 4 }))],
    ["a wrong type", (c) => c.send(INPUT_MESSAGE, input(1, 1, { seq: "1" }))],
    ["a bad pong", (c) => c.send(PONG_MESSAGE, { id: 1, rtt: 5 })],
    ["an unknown message type", (c) => c.send("setPosition", { x: 0, y: 0 })],
    ["a body that can't be decoded", (c) => rawSocket(c).send(Uint8Array.of(Protocol.ROOM_DATA, 0xa5, ...Buffer.from("input"), 0xdd, 0xff))],
    ["a valid input sent as a request", (c) => void c.request(INPUT_MESSAGE, input(1, 1)).catch(() => undefined)],
    ["raw bytes", (c) => c.sendBytes(INPUT_MESSAGE, Uint8Array.of(1, 2, 3))],
    ["an empty frame", (c) => rawSocket(c).send(new Uint8Array())],
  ])("kicks for %s, counted once under schema, and applies nothing", async (_case, misbehave) => {
    const { client, room } = await join();
    const rejected = watchRejections();
    const left = closed(client);
    misbehave(client);
    client.send(INPUT_MESSAGE, input(2, 1)); // already on its way when the kick happens
    await expect(left).resolves.toBe(CloseCode.WITH_ERROR);
    await sleep(80);
    expect(rejected()).toEqual({ schema: 1, budget: 0, queue_full: 0, rate_limit: 0, cooldown: 0, dead: 0 });
    expect(room.applied).toEqual([]);
    expect(room.state.players.size).toBe(0);
    expect(kickLogs()).toHaveLength(1);
  });
});

describe("size and rate limits (S2-T08)", () => {
  it("kicks for a message over 512 bytes, but not for its size at exactly 512 (R85-06)", async () => {
    const over = await join();
    const rejected = watchRejections();
    const overLeft = closed(over.client);
    rawSocket(over.client).send(frameOfSize(MAX_MESSAGE_BYTES + 1));
    await overLeft;
    await expect.poll(() => over.room.state.players.size).toBe(0);
    expect(rejected()).toMatchObject({ rate_limit: 1, schema: 0 });
    expect(kickLogs()).toEqual([expect.objectContaining({ reason: "message_size" })]);

    // 512 bytes gets past the size check and is judged by the schema instead.
    const exact = await join();
    const exactLeft = closed(exact.client);
    rawSocket(exact.client).send(frameOfSize(MAX_MESSAGE_BYTES));
    await exactLeft;
    expect(rejected()).toMatchObject({ rate_limit: 1, schema: 1 });
  });

  it("allows exactly 60 messages in one second and kicks at the 61st", async () => {
    const { client, room } = await join();
    const rejected = watchRejections();
    // Stale pongs: valid messages without side effects.
    for (let i = 0; i < MAX_MESSAGES_PER_SECOND; i++) client.send(PONG_MESSAGE, { id: 4_000_000 });
    await sleep(200);
    expect(room.clients).toHaveLength(1);
    expect(rejected().rate_limit).toBe(0);
    const left = closed(client);
    client.send(PONG_MESSAGE, { id: 4_000_000 });
    await expect(left).resolves.toBe(CloseCode.WITH_ERROR);
    expect(rejected().rate_limit).toBe(1);
    expect(room.state.players.size).toBe(0);
    expect(kickLogs()).toEqual([expect.objectContaining({ reason: "message_rate" })]);
  });

  it("kicks for a burst spread over the end of a second, however the seconds are counted", async () => {
    const { client, room } = await join({ pongs: false });
    const rejected = watchRejections();
    const send = (count: number) => {
      for (let i = 0; i < count; i++) client.send(PONG_MESSAGE, { id: 4_000_000 });
    };
    const left = closed(client);
    send(1);
    await sleep(900);
    send(59);
    await sleep(130);
    expect(room.clients).toHaveLength(1); // 60 so far: allowed
    send(60); // 119 within about 130 ms
    await expect(left).resolves.toBe(CloseCode.WITH_ERROR);
    expect(rejected().rate_limit).toBe(1);
    expect(room.state.players.size).toBe(0);
    expect(kickLogs()).toEqual([expect.objectContaining({ reason: "message_rate" })]);
  });

  it("applies to the hello room too", async () => {
    const client: TestClient = await sdk.joinOrCreate(HELLO_ROOM);
    client.onMessage("hello", () => undefined);
    const left = closed(client);
    for (let i = 0; i <= MAX_MESSAGES_PER_SECOND; i++) client.send("hello", { greeting: "x" });
    await expect(left).resolves.toBe(CloseCode.WITH_ERROR);
  });
});

describe("a flood and a stall over real sockets", () => {
  it("kicks a client that keeps overflowing its queue, once, after more than 2 s", { timeout: 10_000 }, async () => {
    const { client, room, direction } = await join({ pongs: false });
    const rejected = watchRejections();
    let leftAt = 0;
    client.onLeave(() => void (leftAt = performance.now()));
    const start = performance.now();
    let seq = 0;
    // 55 messages/s: over the 30/s budget, under the message limit.
    while (!leftAt && performance.now() - start < 7_000) {
      const due = Math.floor(((performance.now() - start) / 1000) * 55);
      while (seq < due) client.send(INPUT_MESSAGE, input(++seq, direction));
      await sleep(10);
    }
    expect(leftAt - start).toBeGreaterThan(2_000);
    expect(kickLogs()).toEqual([expect.objectContaining({ reason: "queue_overflow" })]);
    expect(rejected().queue_full).toBeGreaterThan(0);
    expect(rejected().rate_limit).toBe(0);
    expect(room.state.players.size).toBe(0);
  });

  it("lets an honest 30 Hz client catch up after a 200 ms stall without a kick (R80-03)", { timeout: 10_000 }, async () => {
    const { client, room, player, direction } = await join();
    const x0 = player.x;
    const start = performance.now();
    let seq = 0;
    let stalled = false;
    while (seq < 60) {
      if (seq >= 30 && !stalled) {
        stalled = true;
        block(200); // the inputs due meanwhile go out together afterwards
      }
      const due = Math.min(60, Math.floor(((performance.now() - start) / 1000) * 30));
      while (seq < due) client.send(INPUT_MESSAGE, input(++seq, direction));
      await sleep(5);
    }
    await expect.poll(() => player.lastProcessedSeq).toBe(60);
    expect(room.clients).toHaveLength(1);
    expect(player.x).toBeCloseTo(x0 + direction * 60 * PLAYER_SPEED, 6);
    for (let i = 1; i < room.applied.length; i++) expect(room.applied[i]! - room.applied[i - 1]!).toBeLessThanOrEqual(2);
  });
});

describe("kicked players leave at once (S2-T13)", () => {
  it("removes a client that never completes the close handshake within 1 s, holds no slot and refuses its return", async () => {
    const observer = await join();
    const cheat = await join();
    const { room } = observer;
    await expect.poll(() => playersSeenBy(observer.client)).toHaveLength(2);
    const token = cheat.client.reconnectionToken;
    cheat.client.reconnection.enabled = false;
    // The close frame never arrives and is never answered, as suspected behind Render's proxy.
    proxy.muteServer(cheat.client.sessionId);
    cheat.client.send("setPosition", {});

    await expect.poll(() => kickLogs().length, { interval: 5 }).toBe(1);
    const kickedAt = performance.now();
    expect(room.state.players.has(cheat.client.sessionId)).toBe(false);
    await expect.poll(() => playersSeenBy(observer.client), { interval: 5 }).toEqual([observer.client.sessionId]);
    expect(performance.now() - kickedAt).toBeLessThan(1_000);
    await expect(sdk.reconnect(token)).rejects.toThrow();
    // The seat itself is free too: the socket was destroyed, not left to time out.
    await expect.poll(() => room.clients.length, { interval: 5 }).toBe(1);
    expect(performance.now() - kickedAt).toBeLessThan(1_000);
    await expect(sdk.reconnect(token)).rejects.toThrow();
    expect(room.state.players.size).toBe(1);
  });
});

describe("reconnection (S2-T09)", () => {
  it("resumes the same slot, position and lastProcessedSeq within 20 s, and stands still meanwhile", async () => {
    const { client, room, player, direction } = await join();
    for (let seq = 1; seq <= 5; seq++) client.send(INPUT_MESSAGE, input(seq, direction));
    await expect.poll(() => player.lastProcessedSeq).toBe(5);
    const at = { x: player.x, y: player.y };
    cutConnection(client);
    await expect.poll(() => room.clients.length).toBe(0); // everyone is gone, but the room waits (R85-12)
    await sleep(300);
    expect(room.state.players.get(client.sessionId)).toBe(player);
    expect(player).toMatchObject({ ...at, vx: 0, vy: 0, lastProcessedSeq: 5 });

    const back: TestClient = await sdk.reconnect(client.reconnectionToken);
    back.onMessage(PING_MESSAGE, () => undefined);
    expect(back.sessionId).toBe(client.sessionId);
    expect(room.state.players.get(back.sessionId)).toBe(player);
    expect(player).toMatchObject({ ...at, lastProcessedSeq: 5 });
    back.send(INPUT_MESSAGE, input(5, direction)); // already applied: ignored
    back.send(INPUT_MESSAGE, input(6, direction));
    await expect.poll(() => player.lastProcessedSeq).toBe(6);
    expect(player.x).toBeCloseTo(at.x + direction * PLAYER_SPEED, 9);

    // The new connection is policed like the first.
    const left = closed(back);
    back.send("setPosition", {});
    await expect(left).resolves.toBe(CloseCode.WITH_ERROR);
    expect(room.state.players.size).toBe(0);
  });

  it("discards inputs still queued at the disconnect, and accepts their seqs from the returning client (R85-09)", async () => {
    const { client, room, player, direction } = await join();
    for (let seq = 1; seq <= 10; seq++) client.send(INPUT_MESSAGE, input(seq, direction));
    await expect.poll(() => player.lastProcessedSeq, { interval: 1 }).toBeGreaterThan(0);
    cutConnection(client);
    await expect.poll(() => room.clients.length, { interval: 1 }).toBe(0);
    const applied = player.lastProcessedSeq;
    const x = player.x;
    await sleep(200);
    expect(player.lastProcessedSeq).toBe(applied);
    expect(player.x).toBe(x);
    const back: TestClient = await sdk.reconnect(client.reconnectionToken);
    back.onMessage(PING_MESSAGE, () => undefined);
    back.send(INPUT_MESSAGE, input(applied + 1, direction));
    await expect.poll(() => player.lastProcessedSeq).toBe(applied + 1);
  });

  it("releases the slot at once when a player leaves on purpose", async () => {
    const { client, room } = await join();
    const token = client.reconnectionToken;
    await join();
    await client.leave();
    expect(room.state.players.size).toBe(1);
    await expect(sdk.reconnect(token)).rejects.toThrow();
  });

  it("holds the slot for 20 s against newcomers, then releases it and refuses the return", { timeout: 40_000 }, async () => {
    expect(RECONNECTION_WINDOW_S).toBe(20);
    const all = [];
    for (let i = 0; i < MAX_PLAYERS; i++) all.push(await join());
    const [dropped, ...rest] = all as [(typeof all)[number], ...typeof all];
    const { room } = dropped;
    cutConnection(dropped.client);
    await expect.poll(() => room.clients.length).toBe(MAX_PLAYERS - 1);
    const droppedAt = performance.now();
    const newcomer = await join(); // R85-11
    expect(newcomer.room.roomId).not.toBe(room.roomId);

    await sleep(19_000 - (performance.now() - droppedAt));
    expect(room.state.players.has(dropped.client.sessionId)).toBe(true);
    await expect.poll(() => room.state.players.has(dropped.client.sessionId), { timeout: 3_000 }).toBe(false);
    expect(performance.now() - droppedAt).toBeGreaterThan(19_800);
    await expect(sdk.reconnect(dropped.client.reconnectionToken)).rejects.toThrow();
    // The others were not disturbed, and the free slot can be taken.
    expect(room.clients).toHaveLength(rest.length);
    await expect.poll(async () => (await join()).room.roomId).toBe(room.roomId);
  });
});
