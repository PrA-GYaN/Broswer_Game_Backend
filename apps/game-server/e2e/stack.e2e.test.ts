/**
 * End-to-end tests against the running stack (S0-T06, CI-02): Postgres and Redis
 * from infra/docker-compose.yml and the built game server on :2567. They prove
 * the server is up with Redis connected and that a real client can join a room
 * through RedisPresence + RedisDriver.
 *
 * Start the stack first (CI does this), then run `pnpm e2e`.
 */
import { Client } from "@colyseus/sdk";
import {
  ARENA_ROOM,
  CORE_MODE,
  HELLO_ROOM,
  INPUT_MESSAGE,
  PROTOCOL_MISMATCH_CODE,
  PROTOCOL_VERSION,
  arenaJoinOptions,
  arenaStateSchema,
} from "@pragyan0000/arena-protocol";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";

const GAME_SERVER_WS = process.env.E2E_GAME_SERVER_URL ?? "ws://localhost:2567";
const GAME_SERVER_HTTP = GAME_SERVER_WS.replace(/^ws/, "http");

/**
 * Leaves a room without waiting forever for the close handshake. Through
 * Render's proxy the server removes the player at once, but the client's
 * leave() promise never settles (the closing frame doesn't come back), so the
 * tests don't block on it.
 */
async function leave(...rooms: Array<{ leave(): Promise<unknown> }>): Promise<void> {
  await Promise.race([Promise.all(rooms.map((r) => r.leave().catch(() => undefined))), sleep(2_000)]);
}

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
      await leave(room);
    }
  });

  it("reports the protocol version it speaks", async () => {
    const res = await fetch(`${GAME_SERVER_HTTP}/healthz`);
    expect(await res.json()).toMatchObject({ protocolVersion: PROTOCOL_VERSION });
  });
});

describe("arena room through RedisPresence + RedisDriver (S1)", () => {
  it("puts two clients with the same mode in one room, moves a player by input, and syncs serverTick", { timeout: 15_000 }, async () => {
    // A mode of its own, so rooms left by other runs can't interfere.
    const mode = `e2e-${Date.now().toString(36)}`;
    const a = await new Client(GAME_SERVER_WS).joinOrCreate(ARENA_ROOM, arenaJoinOptions(mode));
    const b = await new Client(GAME_SERVER_WS).joinOrCreate(ARENA_ROOM, arenaJoinOptions(mode));
    const other = await new Client(GAME_SERVER_WS).joinOrCreate(ARENA_ROOM, arenaJoinOptions(CORE_MODE));
    try {
      expect(b.roomId).toBe(a.roomId);
      expect(other.roomId).not.toBe(a.roomId);

      const serverTick = () => (a.state as { serverTick?: number } | undefined)?.serverTick ?? -1;
      await expect.poll(serverTick).toBeGreaterThanOrEqual(0);
      const tick0 = serverTick();
      // Both clients see both players, and serverTick keeps advancing.
      await expect.poll(() => Object.keys(arenaStateSchema.parse(b.state.toJSON()).players).length).toBe(2);
      await expect.poll(serverTick).toBeGreaterThan(tick0 + 10);

      const me = () => arenaStateSchema.parse(b.state.toJSON()).players[a.sessionId]!;
      const x0 = me().x;
      const dir = x0 < 800 ? 1 : -1;
      a.send(INPUT_MESSAGE, { seq: 1, move: { x: dir, y: 0 }, aim: 0, actions: 0, viewTick: 0 });
      // The other client sees the move made by the server.
      await expect.poll(() => me().lastProcessedSeq).toBe(1);
      expect(me().x).not.toBe(x0);
    } finally {
      await leave(a, b, other);
    }
  });

  // Also run this against Render: its proxy may never pass on the close handshake (S2-T13).
  it("removes a kicked player for everyone else at once", { timeout: 15_000 }, async () => {
    const mode = `e2e-kick-${Date.now().toString(36)}`;
    const observer = await new Client(GAME_SERVER_WS).joinOrCreate(ARENA_ROOM, arenaJoinOptions(mode));
    const cheat = await new Client(GAME_SERVER_WS).joinOrCreate(ARENA_ROOM, arenaJoinOptions(mode));
    try {
      const seen = () => Object.keys(arenaStateSchema.parse(observer.state.toJSON()).players);
      await expect.poll(seen).toHaveLength(2);
      cheat.send("setPosition", { x: 0, y: 0 });
      // 1 s, plus the time the message and the patch spend on the network.
      await expect.poll(seen, { timeout: 2_000 }).toEqual([observer.sessionId]);
    } finally {
      await leave(observer, cheat);
    }
  });

  it("tells a client with another PROTOCOL_VERSION to refresh", async () => {
    await expect(
      new Client(GAME_SERVER_WS).joinOrCreate(ARENA_ROOM, { ...arenaJoinOptions(), protocolVersion: PROTOCOL_VERSION + 1 }),
    ).rejects.toMatchObject({ code: PROTOCOL_MISMATCH_CODE, message: expect.stringMatching(/refresh/) });
  });
});
