/**
 * The life of a match room over real sockets and matchmaking (S4-T13): who can
 * join when, the lock, reconnection, results and disposal, with short phases. The
 * real ones are in lifecycle-timing.integration.test.ts. Exact timing, scores and
 * the 180 s limit are tested tick by tick in lifecycle.test.ts.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { CloseCode, matchMaker } from "@colyseus/core";
import { ACTION_FIRE, ARENA_MAP, ELIMINATION_SCORE, LAST_STANDING_SCORE } from "@pragyan0000/arena-game-core";
import type { MatchResult } from "@arena/db";
import { ALREADY_IN_ROOM_CODE, ARENA_ROOM, INPUT_MESSAGE, MATCH_STARTED_CODE, arenaJoinOptions } from "@pragyan0000/arena-protocol";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MAX_PLAYERS } from "../src/rooms/ArenaMatchRoom.js";
import { input, type TestClient } from "./helpers.js";
import { setResultSink } from "../src/results/sink.js";
import { QUICK, QUICK_BOTS, answerPings, closed, exists, matchServer, seenBy, untilPhase } from "./match-server.js";

const logs: Array<Record<string, unknown>> = [];
const server = matchServer(2571, logs); // 2568 to 2570 are taken by the other integration files
const { join, roomOf, cutConnection } = server;

beforeAll(server.start);
beforeEach(() => void (logs.length = 0));
afterEach(server.cleanup);
afterAll(server.stop);

/** `hunter` walks up to `target` and shoots, like a real client, until the match is over. */
async function hunt(hunter: TestClient, target: TestClient): Promise<void> {
  for (let seq = 1; seq < 1_500; seq++) {
    const { phase, players, serverTick } = seenBy(hunter);
    if (phase !== "playing") return;
    const [me, them] = [players[hunter.sessionId]!, players[target.sessionId]!];
    const [dx, dy] = [them.x - me.x, them.y - me.y];
    const near = Math.hypot(dx, dy) < 200;
    const axis = (d: number) => (near || Math.abs(d) < 10 ? 0 : d > 0 ? 1 : -1);
    hunter.send(INPUT_MESSAGE, { seq, move: { x: axis(dx), y: axis(dy) }, aim: Math.atan2(dy, dx), actions: near ? ACTION_FIRE : 0, viewTick: serverTick });
    await sleep(1000 / 30);
  }
}

describe("a full round over real sockets (R80-09-00)", () => {
  it("goes from the first join through every phase to disposal", { timeout: 40_000 }, async () => {
    const [a, b] = [await join(), await join()];
    const room = roomOf(a);
    const phases = [seenBy(a).phase];
    a.onStateChange(() => {
      const { phase } = seenBy(a);
      if (phase !== phases.at(-1)) phases.push(phase);
    });
    await untilPhase(a, "playing");
    const { matchId } = seenBy(a);
    expect(room.matchRecord).toMatchObject({ id: matchId, map: ARENA_MAP.id, region: "test-region", serverVersion: "abc123" });

    await hunt(a, b);
    const endedAt = performance.now();
    const results = seenBy(a);
    expect(results).toMatchObject({ phase: "ended", matchId });
    const [own, other] = [results.scores[a.sessionId]!, results.scores[b.sessionId]!];
    expect(own).toMatchObject({ eliminations: 1, placement: 1 });
    expect(other).toMatchObject({ eliminations: 0, placement: 2 });
    expect(own.score - other.score).toBe(ELIMINATION_SCORE + LAST_STANDING_SCORE);

    const codes = await Promise.all([closed(a), closed(b)]);
    expect(codes).toEqual([CloseCode.CONSENTED, CloseCode.CONSENTED]);
    expect(performance.now() - endedAt).toBeGreaterThan(800); // the results stayed for their 1 s
    expect(["waiting", "countdown", "playing", "ended"]).toEqual(phases.filter((p) => p !== "disposed"));
    await expect.poll(() => exists(a.roomId)).toBe(false);
    await expect.poll(() => logs.filter((l) => l["msg"] === "arena room disposed")).toEqual([expect.objectContaining({ phase: "disposed", matchId })]);
    expect(logs.filter((l) => l["level"] === "error")).toEqual([]);
  });
});

describe("the end of the results (R30-20-00)", () => {
  it("is a normal leave for clients behind a proxy that swallows the close code", async () => {
    const [a, b] = [await join(), await join()];
    await untilPhase(a, "playing");
    // As behind Render's proxy: no closing frame arrives, and later the connection is just gone.
    const { ref } = roomOf(a).clients.get(a.sessionId)!;
    const socket = ref as unknown as { close(): void; terminate(): void };
    socket.close = () => void setTimeout(() => socket.terminate(), 100);
    await b.leave();
    // Without the leave message this is 1006, and the SDK tries to reconnect.
    await expect(closed(a)).resolves.toBe(CloseCode.CONSENTED);
  });
});

describe("the lock (R80-06-00)", () => {
  it("8 players start the countdown at once, and a ninth gets another room (R85-03)", async () => {
    const clients = [];
    for (let i = 0; i < MAX_PLAYERS; i++) clients.push(await join(ARENA_ROOM));
    await untilPhase(clients[0]!, "countdown");
    expect(seenBy(clients[0]!).serverTick).toBeLessThan(290); // long before the 10 s are over
    expect(new Set(clients.map((c) => c.roomId)).size).toBe(1);
    expect((await join(ARENA_ROOM)).roomId).not.toBe(clients[0]!.roomId);
  });

  it("keeps newcomers out by matchmaking, by room id and with a late seat, also after someone leaves", async () => {
    const [a, b, c] = [await join(), await join(), await join()];
    // A seat reserved during the countdown, but not used until the match has started.
    await untilPhase(a, "countdown");
    const seat = await matchMaker.joinById(a.roomId, arenaJoinOptions());
    await untilPhase(a, "playing");
    await expect(server.sdk.consumeSeatReservation(seat as never)).rejects.toMatchObject({ code: MATCH_STARTED_CODE });

    const refused = async () => {
      await expect(server.sdk.joinById(a.roomId, arenaJoinOptions())).rejects.toThrow(/locked/);
      const other = await join();
      expect(other.roomId).not.toBe(a.roomId);
    };
    await refused();
    await c.leave();
    expect(roomOf(a).locked).toBe(true);
    await refused();
    await expect.poll(() => Object.keys(seenBy(a).players).sort()).toEqual([a.sessionId, b.sessionId].sort());
    expect(logs.filter((l) => l["level"] === "error")).toEqual([]);
  });

  it("holds against a full room's automatic lock too: a leaving player doesn't reopen it (R95-02-00)", async () => {
    const clients = [];
    for (let i = 0; i < MAX_PLAYERS; i++) clients.push(await join());
    await untilPhase(clients[0]!, "playing");
    await clients[7]!.leave();
    await sleep(100);
    const [listing] = await matchMaker.query({ roomId: clients[0]!.roomId });
    expect(listing).toMatchObject({ locked: true, clients: 7 });
    expect((await join()).roomId).not.toBe(clients[0]!.roomId);
  });

  it("refuses a seat asked for by a request that found the room just before it locked", async () => {
    const [a] = [await join(), await join()];
    const [listing] = await matchMaker.query({ roomId: a.roomId });
    await untilPhase(a, "playing");
    await expect(matchMaker.reserveSeatFor(listing!, arenaJoinOptions())).rejects.toThrow(/full/);
  });
});

describe("reconnection during a match (R30-07-00, R80-08-00)", () => {
  it("gives a player of a locked match their character back, in the same match", async () => {
    const [a, b] = [await join(), await join()];
    await untilPhase(a, "playing");
    const room = roomOf(a);
    const { matchId } = seenBy(a);
    a.send(INPUT_MESSAGE, input(1, 1));
    await expect.poll(() => room.state.players.get(a.sessionId)!.lastProcessedSeq).toBe(1);
    const player = room.state.players.get(a.sessionId)!;
    const at = { x: player.x, y: player.y };
    cutConnection(a);
    await expect.poll(() => room.clients.length).toBe(1);
    const back: TestClient = await server.sdk.reconnect(a.reconnectionToken);
    answerPings(back);
    await back.waitForInitialState();
    expect(back.sessionId).toBe(a.sessionId);
    expect(room.state.players.get(back.sessionId)).toBe(player);
    expect(player).toMatchObject({ ...at, alive: true, lastProcessedSeq: 1 });
    expect(seenBy(back)).toMatchObject({ phase: "playing", matchId });
    expect(room.matchRecord!.id).toBe(matchId);
    expect(room.locked).toBe(true);
    expect(Object.keys(seenBy(b).scores)).toHaveLength(2);
  });
});

describe("empty rooms (R30-21-00, R85-06)", () => {
  it.each(["waiting", "countdown", "playing", "ended"] as const)("are disposed when everyone leaves while %s", async (phase) => {
    const clients = [await join(), await join()];
    const { roomId } = clients[0]!;
    if (phase === "ended") {
      await untilPhase(clients[0]!, "playing");
      await clients.pop()!.leave();
    }
    await untilPhase(clients[0]!, phase);
    await Promise.all(clients.map((c) => c.leave()));
    await expect.poll(() => exists(roomId), { timeout: 3_000 }).toBe(false);
  });
});

describe("results for the recorder (S6)", () => {
  it("come from a match that every human left, once Colyseus closes the room (R80-04-00)", { timeout: 15_000 }, async () => {
    const results: MatchResult[] = [];
    setResultSink((result) => void results.push(result));
    try {
      const [a, b] = [await join(QUICK_BOTS, "left-1"), await join(QUICK_BOTS, "left-2")];
      await untilPhase(a, "playing");
      const { matchId } = seenBy(a);
      await a.leave();
      await b.leave();
      await expect.poll(() => results.length, { timeout: 5_000 }).toBe(1);
      expect(results[0]).toMatchObject({ id: matchId, endReason: "abandoned" });
      expect(results[0]!.players.flatMap((p) => p.userId ?? []).sort()).toEqual(["left-1", "left-2"]);
      expect(results[0]!.players.filter((p) => p.botName !== null)).toHaveLength(4);
    } finally {
      setResultSink(undefined);
    }
  });

  it("never have a player twice: a second tab is refused, a reloaded page is let in (R85-01-00)", { timeout: 15_000 }, async () => {
    const first = await join(QUICK, "same");
    await expect(join(QUICK, "same")).rejects.toMatchObject({ code: ALREADY_IN_ROOM_CODE });
    cutConnection(first);
    await expect.poll(() => roomOf(first).occupancy.humans).toBe(0);
    const second = await join(QUICK, "same");
    expect(second.roomId).toBe(first.roomId);
    expect(Object.keys(seenBy(second).players)).toEqual([second.sessionId]);
  });
});
