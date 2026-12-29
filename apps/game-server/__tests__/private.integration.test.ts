/** Who gets into which room over real sockets: tokens, bans, private rooms and bots (S5). */
import { setTimeout as sleep } from "node:timers/promises";
import { matchMaker } from "@colyseus/core";
import {
  ARENA_ROOM,
  BANNED_CODE,
  GAME_TOKEN_REJECTED_CODE,
  MATCH_SUMMARY_MESSAGE,
  PRIVATE_ARENA_ROOM,
  ROOM_CODE_REJECTED_CODE,
  arenaJoinOptions,
  matchSummarySchema,
  privateHostOptions,
  privateJoinOptions,
  type MatchSummary,
} from "@pragyan0000/arena-protocol";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BLOCK_MS, kickEverywhere } from "../src/admin/kickChannel.js";
import { MAX_PLAYERS } from "../src/rooms/ArenaMatchRoom.js";
import { newKeyPair, tokenEnv, tokenFor } from "./access-helpers.js";
import { createGameTokens } from "../src/access/gameToken.js";
import type { TestClient } from "./helpers.js";
import { QUICK_BOTS, QUICK_PRIVATE, answerPings, closed, exists, matchServer, seenBy, untilPhase } from "./match-server.js";

const logs: Array<Record<string, unknown>> = [];
const server = matchServer(2573, logs);
const { join, roomOf, cutConnection } = server;

beforeAll(server.start);
beforeEach(() => {
  logs.length = 0;
  server.access.bans.clear();
});
afterEach(server.cleanup);
afterAll(server.stop);

async function ready(client: TestClient): Promise<TestClient> {
  answerPings(client);
  await client.waitForInitialState();
  return client;
}
async function host(bots: boolean, roomName = QUICK_PRIVATE): Promise<TestClient> {
  server.sdk.auth.token = await tokenFor();
  return ready(await server.sdk.create(roomName, privateHostOptions(bots)));
}
async function enter(roomId: string, code: string): Promise<TestClient> {
  server.sdk.auth.token = await tokenFor();
  return ready(await server.sdk.joinById(roomId, privateJoinOptions(code)));
}

describe("the game token (R30-15-00, R80-08-00)", () => {
  it("is needed for every way in, and a refused client creates no room", async () => {
    const otherKey = createGameTokens(tokenEnv({ GAME_TOKEN_KID: "test" }));
    const otherAudience = newKeyPair();
    const wrong = {
      missing: "",
      "signed with another key": (await otherKey.issue({ userId: "u", name: "Nova" })).token,
      "with an unknown kid": (await createGameTokens(tokenEnv({ GAME_TOKEN_KID: "x", GAME_TOKEN_PRIVATE_KEY: otherAudience.privateKey, GAME_TOKEN_PUBLIC_KEYS: { x: otherAudience.publicKey } })).issue({ userId: "u", name: "Nova" })).token,
    };
    const { roomId } = await join(ARENA_ROOM);
    for (const token of Object.values(wrong)) {
      server.sdk.auth.token = token;
      for (const attempt of [
        () => server.sdk.joinOrCreate(ARENA_ROOM, arenaJoinOptions("e2e-other")),
        () => server.sdk.create(ARENA_ROOM, arenaJoinOptions("e2e-other")),
        () => server.sdk.joinById(roomId, arenaJoinOptions()),
        () => server.sdk.create(PRIVATE_ARENA_ROOM, privateHostOptions(true)),
      ]) {
        await expect(attempt()).rejects.toMatchObject({ code: GAME_TOKEN_REJECTED_CODE });
      }
    }
    expect(await matchMaker.query({})).toHaveLength(1);
  });

  it("decides who the player is: join options can't claim an identity", async () => {
    server.sdk.auth.token = await tokenFor("real-user");
    await expect(server.sdk.joinOrCreate(ARENA_ROOM, { ...arenaJoinOptions(), userId: "somebody" })).rejects.toMatchObject({ code: 400 });
    const client = await join(ARENA_ROOM, "real-user");
    expect(seenBy(client).players[client.sessionId]).toMatchObject({ name: "Tester", bot: false });
    expect(logs).toContainEqual(expect.objectContaining({ msg: "player joined", userId: "real-user" }));
  });

  it("doesn't help a banned player, however fresh it is (R85-08-00)", async () => {
    server.access.bans.set("cheat", { reason: "x", expiresAt: null });
    await expect(join(ARENA_ROOM, "cheat")).rejects.toMatchObject({ code: BANNED_CODE });
  });

  it("is not used to come back within the 20 s hold, so an expired one doesn't matter (R40-09)", async () => {
    const a = await join(QUICK_BOTS);
    await untilPhase(a, "playing");
    cutConnection(a);
    await expect.poll(() => roomOf(a).clients.length).toBe(0);
    server.sdk.auth.token = "";
    const back = await ready(await server.sdk.reconnect(a.reconnectionToken));
    expect(back.sessionId).toBe(a.sessionId);
  });
});

describe("a match with bots over real sockets (R80-01-00)", () => {
  it("is played by one human and 5 bots, disposed when the human leaves, and never leaves a bot holding the room", async () => {
    const a = await join(QUICK_BOTS);
    await untilPhase(a, "playing");
    await expect.poll(() => Object.values(seenBy(a).players).filter((p) => p.bot && (p.vx !== 0 || p.vy !== 0)).length).toBeGreaterThan(0);
    expect(roomOf(a).clients).toHaveLength(1);
    await a.leave();
    await expect.poll(() => exists(a.roomId), { timeout: 3_000 }).toBe(false);
    expect(logs.filter((l) => l["level"] === "error")).toEqual([]);
  });

  it("lets a human into a room full of bots during the countdown, and nobody after it (R80-02-00)", async () => {
    const a = await join(QUICK_BOTS);
    await untilPhase(a, "countdown");
    const b = await join(QUICK_BOTS);
    expect(b.roomId).toBe(a.roomId);
    await untilPhase(a, "playing");
    expect(Object.values(seenBy(a).players).filter((p) => p.bot)).toHaveLength(4);
    expect((await join(QUICK_BOTS)).roomId).not.toBe(a.roomId);
  });

  it("sends the summary to the clients when it ends (R80-06-00)", async () => {
    const [a, b] = [await join(), await join()];
    const summary = new Promise<MatchSummary>((resolve) => a.onMessage(MATCH_SUMMARY_MESSAGE, (m: unknown) => resolve(matchSummarySchema.parse(m))));
    await untilPhase(a, "playing");
    await b.leave();
    expect((await summary).participants.map((p) => [p.id, p.placement, p.deaths])).toEqual([[a.sessionId, 1, 0], [b.sessionId, 2, 1]]);
  });
});

describe("private rooms (ROOM-09, R80-10-00, R80-11-00)", () => {
  it("give the host a code that lets others in, and no way in without it", async () => {
    const h = await host(false);
    const { roomCode, botsEnabled } = seenBy(h);
    expect([roomCode, botsEnabled]).toEqual([expect.stringMatching(/^[2-9A-HJKMNP-Z]{6}$/), false]);
    expect(await server.access.roomCodes.find(roomCode)).toEqual({ roomId: h.roomId });
    const other = roomCode.startsWith("A") ? "BBBBBB" : "AAAAAA";
    await expect(enter(h.roomId, other)).rejects.toMatchObject({ code: ROOM_CODE_REJECTED_CODE });
    // The host's options are no way in either.
    server.sdk.auth.token = await tokenFor();
    await expect(server.sdk.joinById(h.roomId, privateHostOptions(true))).rejects.toMatchObject({ code: ROOM_CODE_REJECTED_CODE });
    const guest = await enter(h.roomId, roomCode.toLowerCase());
    expect(guest.roomId).toBe(h.roomId);
    expect(seenBy(guest).botsEnabled).toBe(false); // nobody but the host sets it
    await untilPhase(h, "playing");
    expect(Object.keys(seenBy(h).players)).toHaveLength(2);
    await expect(enter(h.roomId, roomCode)).rejects.toThrow(/locked/);
  });

  it("are never found by matchmaking (R30-23-00)", async () => {
    const h = await host(true, PRIVATE_ARENA_ROOM);
    const stranger = await join(ARENA_ROOM);
    expect(stranger.roomId).not.toBe(h.roomId);
    server.sdk.auth.token = await tokenFor();
    await expect(server.sdk.join(PRIVATE_ARENA_ROOM, privateHostOptions(true))).rejects.toThrow();
    const second = await ready(await server.sdk.joinOrCreate(PRIVATE_ARENA_ROOM, privateHostOptions(true)));
    expect(second.roomId).not.toBe(h.roomId);
    expect(seenBy(second).roomCode).not.toBe(seenBy(h).roomCode);
  });

  it("can't be made with a guest's options", async () => {
    server.sdk.auth.token = await tokenFor();
    await expect(server.sdk.create(QUICK_PRIVATE, privateJoinOptions("K7MPQ2"))).rejects.toMatchObject({ code: ROOM_CODE_REJECTED_CODE });
  });

  it("start with bots if the host wants them, and without them wait for a second human (R30-24-00, R85-04-00)", async () => {
    const [withBots, without] = [await host(true), await host(false)];
    await untilPhase(withBots, "playing");
    expect(Object.keys(seenBy(withBots).players)).toHaveLength(6);
    expect(seenBy(without)).toMatchObject({ phase: "waiting", phaseEndsAt: 0 });
  });

  it("say whether there is room: open, full, started (R85-05-00)", async () => {
    const h = await host(false, PRIVATE_ARENA_ROOM);
    const status = () => matchMaker.remoteRoomCall(h.roomId, "joinStatus" as never);
    expect(await status()).toBe("open");
    const { roomCode } = seenBy(h);
    for (let i = 1; i < MAX_PLAYERS; i++) await enter(h.roomId, roomCode);
    expect(await status()).toBe("full");
    await untilPhase(h, "playing", 8_000);
    expect(await status()).toBe("started");
  }, 15_000);
});

describe("kicks (AUTH-12, R80-14-00)", () => {
  it("end a player's match at once; their reconnection token is dead and their seat gone", async () => {
    const [a, b] = [await join(QUICK_BOTS, "kick-me"), await join(QUICK_BOTS)];
    await untilPhase(a, "playing");
    a.reconnection.enabled = false;
    const left = closed(a);
    expect(kickEverywhere("kick-me")).toEqual([a.roomId]);
    await left;
    await expect.poll(() => a.sessionId in seenBy(b).players).toBe(false);
    await expect(server.sdk.reconnect(a.reconnectionToken)).rejects.toThrow();
    expect(logs).toContainEqual(expect.objectContaining({ msg: "client kicked", reason: "admin", userId: "kick-me" }));
  });

  it("also end a held slot, so the player can't come back (R85-08-00)", async () => {
    const [a, b] = [await join(QUICK_BOTS, "kick-held"), await join(QUICK_BOTS)];
    await untilPhase(a, "playing");
    cutConnection(a);
    await expect.poll(() => roomOf(b).clients.length).toBe(1);
    expect(kickEverywhere("kick-held")).toEqual([b.roomId]);
    await expect(server.sdk.reconnect(a.reconnectionToken)).rejects.toThrow();
    expect(a.sessionId in roomOf(b).state.toJSON().players).toBe(false);
    await sleep(50);
    expect(logs.filter((l) => l["level"] === "error")).toEqual([]);
  });

  it("stop a seat that was reserved just before (R85-08-00)", async () => {
    const a = await join(QUICK_BOTS);
    server.sdk.auth.token = await tokenFor("kick-seat");
    const seat = await server.sdk.http.post("/matchmake/joinOrCreate/" + QUICK_BOTS, { body: arenaJoinOptions() } as never);
    expect(kickEverywhere("kick-seat")).toEqual([]);
    await expect(server.sdk.consumeSeatReservation(seat.data as never)).rejects.toMatchObject({ code: GAME_TOKEN_REJECTED_CODE });
    expect(roomOf(a).clients).toHaveLength(1);
    expect(kickEverywhere("nobody", Date.now() + BLOCK_MS + 1)).toEqual([]); // forgets those whose time is over
  });

});
