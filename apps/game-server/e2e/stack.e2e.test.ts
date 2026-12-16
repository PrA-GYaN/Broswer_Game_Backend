/**
 * End-to-end tests against the running stack (S0-T06, CI-02): Postgres and Redis
 * from infra/docker-compose.yml and the built game server on :2567. They prove
 * the server is up with Redis connected and that a real client can join a room
 * through RedisPresence + RedisDriver.
 *
 * Start the stack first (CI does this), then run `pnpm e2e`.
 */
import { Client } from "@colyseus/sdk";
import { HELLO_ROOM } from "@pragyan0000/arena-protocol";
import { describe, expect, it } from "vitest";

const GAME_SERVER_WS = process.env.E2E_GAME_SERVER_URL ?? "ws://localhost:2567";
const GAME_SERVER_HTTP = GAME_SERVER_WS.replace(/^ws/, "http");

describe("game server stack", () => {
  it("is up with Redis connected", async () => {
    const res = await fetch(`${GAME_SERVER_HTTP}/healthz`);
    expect(res.ok).toBe(true);
    expect(await res.json()).toMatchObject({ status: "ok", redis: true });
  });

  it("lets a client join the hello room and exchange a message", { timeout: 15_000 }, async () => {
    const client = new Client(GAME_SERVER_WS);
    const room = await client.joinOrCreate(HELLO_ROOM);
    try {
      const reply = new Promise<{ reply: string }>((resolve) => room.onMessage("hello", resolve));
      room.send("hello", { greeting: "e2e" });
      await expect(reply).resolves.toMatchObject({ reply: "hello, e2e" });
    } finally {
      await room.leave();
    }
  });
});
