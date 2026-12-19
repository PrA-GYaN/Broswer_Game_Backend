/**
 * Room test harness (S0-T06, SRS §12) using @colyseus/testing.
 * Uses Colyseus' in-memory presence so room tests stay fast and need no Redis;
 * the Redis-backed server is exercised by the end-to-end suite.
 */
import { Server } from "@colyseus/core";
import { boot, type ColyseusTestServer } from "@colyseus/testing";
import { HELLO_ROOM } from "@pragyan0000/arena-protocol";
import * as Sentry from "@sentry/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createLogger, setRootLogger } from "../src/logger.js";
import { ArenaRoom } from "../src/rooms/ArenaRoom.js";
import { HelloRoom } from "../src/rooms/HelloRoom.js";

/** A room whose message handler throws, to check errors reach Sentry. */
class BrokenRoom extends ArenaRoom {
  override messages = {
    explode: () => {
      throw new Error("room handler failed");
    },
  };
}

// Events are kept here instead of being sent anywhere.
const sentryEvents: Sentry.ErrorEvent[] = [];
// Structured log lines, captured instead of written to stdout.
const logs: Array<Record<string, unknown>> = [];

let colyseus: ColyseusTestServer;

beforeAll(async () => {
  setRootLogger(createLogger({}, { write: (line: string) => void logs.push(JSON.parse(line)) }));
  const server = new Server({ greet: false });
  server.define(HELLO_ROOM, HelloRoom);
  server.define("broken", BrokenRoom);
  colyseus = await boot(server, 2568);
  Sentry.init({
    dsn: "https://public@o0.ingest.sentry.io/0",
    defaultIntegrations: false,
    beforeSend: (event) => {
      sentryEvents.push(event);
      return null;
    },
  });
});
afterEach(async () => colyseus.cleanup());
afterAll(async () => {
  await colyseus.shutdown();
  await Sentry.close();
});

describe("HelloRoom (placeholder room test)", () => {
  it("lets a client join and answers a hello message", async () => {
    const room = await colyseus.createRoom(HELLO_ROOM, {});
    const client = await colyseus.connectTo(room);
    expect(room.clients.length).toBe(1);

    const reply = new Promise<{ reply: string }>((resolve) => client.onMessage("hello", resolve));
    client.send("hello", { greeting: "arena" });
    await expect(reply).resolves.toMatchObject({ reply: "hello, arena" });
  });
});

describe("ArenaRoom error reporting (OBS-02)", () => {
  it("reports a message handler error to Sentry, tagged with the room, and keeps the room running", async () => {
    const room = await colyseus.createRoom("broken", {});
    const client = await colyseus.connectTo(room);

    client.send("explode");

    await vi.waitFor(() => expect(sentryEvents).toHaveLength(1));
    const [event] = sentryEvents;
    expect(event?.tags).toMatchObject({ roomName: "broken", roomId: room.roomId, roomMethod: "onMessage" });
    expect(event?.exception?.values?.[0]).toMatchObject({ type: "OnMessageException", value: "room handler failed" });
    expect(room.clients.length).toBe(1);
    // The error is also logged as one structured line tagged with the room (OBS-01).
    expect(logs).toContainEqual(
      expect.objectContaining({
        level: "error",
        roomName: "broken",
        roomId: room.roomId,
        matchId: null,
        roomMethod: "onMessage",
        err: expect.objectContaining({ message: "room handler failed" }),
      }),
    );
  });
});
