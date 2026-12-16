/**
 * Room test harness (S0-T06, SRS §12) using @colyseus/testing.
 * Uses Colyseus' in-memory presence so room tests stay fast and need no Redis;
 * the Redis-backed server is exercised by the end-to-end suite.
 */
import { Server } from "@colyseus/core";
import { boot, type ColyseusTestServer } from "@colyseus/testing";
import { HELLO_ROOM } from "@pragyan0000/arena-protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { HelloRoom } from "../src/rooms/HelloRoom.js";

let colyseus: ColyseusTestServer;

beforeAll(async () => {
  const server = new Server({ greet: false });
  server.define(HELLO_ROOM, HelloRoom);
  colyseus = await boot(server, 2568);
});
afterEach(async () => colyseus.cleanup());
afterAll(async () => colyseus.shutdown());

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
