/** A server with the production arena room and a quick one, for the lifecycle tests over real sockets. */
import { setTimeout as sleep } from "node:timers/promises";
import { Server, matchMaker } from "@colyseus/core";
import { ColyseusSDK } from "@colyseus/sdk";
import { ColyseusTestServer } from "@colyseus/testing";
import { PING_MESSAGE, PONG_MESSAGE, arenaJoinOptions, arenaStateSchema, type ArenaStateSnapshot, type MatchPhase } from "@pragyan0000/arena-protocol";
import { createTransport, defineRooms } from "../src/app.js";
import { createLogger, setRootLogger } from "../src/logger.js";
import type { ArenaMatchRoom } from "../src/rooms/ArenaMatchRoom.js";
import { tokenFor, useTestAccess } from "./access-helpers.js";
import { HumansOnlyRoom, QuickArenaRoom, QuickBotRoom, QuickPrivateRoom, startProxy, type TestClient } from "./helpers.js";

export const QUICK = "arena-quick";
export const QUICK_BOTS = "arena-quick-bots";
export const QUICK_PRIVATE = "arena-quick-private";
export const HUMANS_ONLY = "arena-humans";
const SETTINGS = { interpDelayMs: 120, region: "test-region", serverVersion: "abc123", botDifficulty: "normal" as const };

export const answerPings = (client: TestClient) => client.onMessage(PING_MESSAGE, ({ id }: { id: number }) => client.send(PONG_MESSAGE, { id }));
export const seenBy = (client: TestClient): ArenaStateSnapshot => arenaStateSchema.parse((client.state as { toJSON(): unknown }).toJSON());
/** Resolves as soon as the client sees the room in `phase`. */
export async function untilPhase(client: TestClient, phase: MatchPhase, timeoutMs = 5_000): Promise<void> {
  const until = performance.now() + timeoutMs;
  while (seenBy(client).phase !== phase) {
    if (performance.now() > until) throw new Error(`still ${seenBy(client).phase} after ${timeoutMs} ms, not ${phase}`);
    await sleep(10);
  }
}
export const closed = (client: TestClient) => new Promise<number>((resolve) => client.onLeave((code) => resolve(code)));
export const exists = async (roomId: string) => (await matchMaker.query({ roomId })).length > 0;

/** Clients connect through a proxy, so that a test can break their connection. */
export function matchServer(port: number, logs: Array<Record<string, unknown>>) {
  let colyseus: ColyseusTestServer;
  let proxy: Awaited<ReturnType<typeof startProxy>>;
  let sdk: ColyseusSDK;
  let access: ReturnType<typeof useTestAccess>;
  return {
    get sdk() {
      return sdk;
    },
    get access() {
      return access;
    },
    async start(): Promise<void> {
      access = useTestAccess();
      setRootLogger(createLogger({}, { write: (line: string) => void logs.push(JSON.parse(line)) }));
      const server = new Server({ greet: false, transport: createTransport() });
      defineRooms(server, SETTINGS);
      server.define(QUICK, QuickArenaRoom, SETTINGS).filterBy(["mode"]);
      server.define(QUICK_BOTS, QuickBotRoom, SETTINGS).filterBy(["mode"]);
      server.define(QUICK_PRIVATE, QuickPrivateRoom, SETTINGS);
      server.define(HUMANS_ONLY, HumansOnlyRoom, SETTINGS).filterBy(["mode"]);
      await server.listen(port);
      colyseus = new ColyseusTestServer(server);
      proxy = await startProxy(port);
      sdk = new ColyseusSDK(`ws://127.0.0.1:${proxy.port}`);
    },
    async cleanup(): Promise<void> {
      await colyseus.cleanup();
    },
    async stop(): Promise<void> {
      proxy.close();
      await colyseus.shutdown();
    },
    async join(roomName = QUICK, userId?: string): Promise<TestClient> {
      sdk.auth.token = await tokenFor(userId);
      const client: TestClient = await sdk.joinOrCreate(roomName, arenaJoinOptions());
      answerPings(client);
      await client.waitForInitialState();
      return client;
    },
    roomOf: (client: TestClient) => colyseus.getRoomById<ArenaMatchRoom>(client.roomId),
    /** Breaks a client's connection. The SDK is told not to reconnect by itself: the tests do it. */
    cutConnection(client: TestClient): void {
      client.reconnection.enabled = false;
      proxy.cut(client.sessionId);
    },
  };
}
