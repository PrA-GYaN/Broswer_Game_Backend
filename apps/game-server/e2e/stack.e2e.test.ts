/**
 * End-to-end tests against the running stack (S0-T06, CI-02): Postgres and Redis
 * from infra/docker-compose.yml and the built game server on :2567. They prove
 * the server is up with Redis connected and that a real guest gets a session, a game
 * token and a room through RedisPresence + RedisDriver.
 *
 * Start the stack first (CI does this), then run `pnpm e2e`.
 */
import { Client } from "@colyseus/sdk";
import {
  ARENA_3D_ROOM,
  Action3d,
  FPS_MODE,
  PRIVATE_ARENA_3D_ROOM,
  SHOTS_MESSAGE,
  arena3dStateSchema,
  shots3dMsgSchema,
  type Shot3dMsg,
  Action,
  ARENA_ROOM,
  BULLET_START_MESSAGE,
  CORE_MODE,
  GAME_TOKEN_REJECTED_CODE,
  INPUT_MESSAGE,
  PING_MESSAGE,
  PONG_MESSAGE,
  PRIVATE_ARENA_ROOM,
  PROTOCOL_MISMATCH_CODE,
  PROTOCOL_VERSION,
  WEAPONS,
  arenaJoinOptions,
  arenaStateSchema,
  bulletStartMsgSchema,
  gameTokenResponseSchema,
  leaderboardResponseSchema,
  matchDetailSchema,
  matchHistoryResponseSchema,
  privateHostOptions,
  privateJoinOptions,
  profileResponseSchema,
  roomLookupResponseSchema,
  statsResponseSchema,
  type ArenaStateSnapshot,
  type BulletStart,
} from "@pragyan0000/arena-protocol";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";

const GAME_SERVER_WS = process.env.E2E_GAME_SERVER_URL ?? "ws://localhost:2567";
/** The website the tests act as: one of the server's ALLOWED_ORIGINS. */
const ORIGIN = process.env.E2E_ORIGIN ?? "http://localhost:3000";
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

const sessions = new Map<string, Promise<string>>();
/** A guest's session token. Tests share the guests, so a run stays within the sign-in limit. */
function sessionOf(guest: string): Promise<string> {
  let session = sessions.get(guest);
  if (!session) {
    session = fetch(`${GAME_SERVER_HTTP}/api/auth/sign-in/anonymous`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: "{}" }).then((res) => {
      expect(res.status).toBe(200);
      return res.headers.get("set-auth-token")!;
    });
    sessions.set(guest, session);
  }
  return session;
}
/** An SDK client that joins as this guest. */
async function clientOf(guest: string): Promise<Client> {
  const res = await fetch(`${GAME_SERVER_HTTP}/api/game-token`, { method: "POST", headers: { authorization: `Bearer ${await sessionOf(guest)}` } });
  const client = new Client(GAME_SERVER_WS);
  client.auth.token = gameTokenResponseSchema.parse(await res.json()).token;
  return client;
}

/** The match that guests a (who won) and b played to the end, and its mode, which is of this run alone. */
const played = { mode: `e2e-full-${Date.now().toString(36)}`, matchId: "" };
const read = (path: string, headers: Record<string, string> = {}) => fetch(`${GAME_SERVER_HTTP}${path}`, { headers });

/** The first full state a client receives. */
async function stateOf(room: { state: unknown }): Promise<ArenaStateSnapshot> {
  const read = () => arenaStateSchema.safeParse((room.state as { toJSON?(): unknown } | undefined)?.toJSON?.());
  await expect.poll(() => read().data?.mode).toBeTruthy();
  return read().data!;
}

describe("game server stack", () => {
  it("is up with Redis connected", async () => {
    const res = await fetch(`${GAME_SERVER_HTTP}/healthz`);
    expect(res.ok).toBe(true);
    expect(await res.json()).toMatchObject({ status: "ok", redis: true });
  });

  it("reports the protocol version it speaks", async () => {
    const res = await fetch(`${GAME_SERVER_HTTP}/healthz`);
    expect(await res.json()).toMatchObject({ protocolVersion: PROTOCOL_VERSION });
  });
});

describe("arena room through RedisPresence + RedisDriver (S1)", () => {
  it("puts two clients with the same mode in one room, moves a player by input, and syncs serverTick", { timeout: 40_000 }, async () => {
    // A mode of its own, so rooms left by other runs can't interfere.
    const mode = `e2e-${Date.now().toString(36)}`;
    const a = await (await clientOf("a")).joinOrCreate(ARENA_ROOM, arenaJoinOptions(mode));
    const b = await (await clientOf("b")).joinOrCreate(ARENA_ROOM, arenaJoinOptions(mode));
    const other = await (await clientOf("c")).joinOrCreate(ARENA_ROOM, arenaJoinOptions(CORE_MODE));
    try {
      expect(b.roomId).toBe(a.roomId);
      expect(other.roomId).not.toBe(a.roomId);

      const serverTick = () => (a.state as { serverTick?: number } | undefined)?.serverTick ?? -1;
      await expect.poll(serverTick).toBeGreaterThanOrEqual(0);
      const tick0 = serverTick();
      // Both clients see both players, and serverTick keeps advancing.
      await expect.poll(() => Object.keys(arenaStateSchema.parse(b.state.toJSON()).players).length).toBe(2);
      await expect.poll(serverTick).toBeGreaterThan(tick0 + 10);

      // Players can only move once the match has started: 10 s of waiting and a 5 s countdown.
      await expect.poll(() => arenaStateSchema.parse(b.state.toJSON()).phase, { timeout: 25_000 }).toBe("playing");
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

  // Against production this measures the promise to a lone visitor (R80-01-00), apart from the page load.
  it("has a lone guest playing against bots within 15 s of signing in (S5)", { timeout: 30_000 }, async () => {
    const start = performance.now();
    const solo = `solo-${Date.now()}`;
    const room = await (await clientOf(solo)).joinOrCreate(ARENA_ROOM, arenaJoinOptions(`e2e-solo-${Date.now().toString(36)}`, "shotgun"));
    const bullets: BulletStart[] = [];
    room.onMessage(BULLET_START_MESSAGE, (message: unknown) => bullets.push(...bulletStartMsgSchema.parse(message)));
    try {
      await expect.poll(() => arenaStateSchema.safeParse(room.state.toJSON()).data?.phase, { timeout: 20_000 }).toBe("playing");
      expect(performance.now() - start).toBeLessThan(15_000);
      const players = Object.values(arenaStateSchema.parse(room.state.toJSON()).players);
      expect(players.filter((p) => p.bot && p.name.startsWith("[BOT] "))).toHaveLength(5);
      expect(players.filter((p) => !p.bot)).toHaveLength(1);
      // S7: the weapon the guest picked, and one bot with each.
      expect(players.filter((p) => !p.bot).map((p) => p.weapon)).toEqual(["shotgun"]);
      expect(players.filter((p) => p.bot).map((p) => p.weapon).sort()).toEqual([...WEAPONS].sort());
      room.send(INPUT_MESSAGE, { seq: 1, move: { x: 0, y: 0 }, aim: 0, actions: Action.FIRE, viewTick: 0 });
      await expect.poll(() => bullets.filter((b) => b.shooterId === room.sessionId && b.weapon === "shotgun").length).toBe(8);
    } finally {
      await leave(room);
    }
  });

  it("has a lone guest playing the 3D mode against bots, and finds a private 3D room by its code (S8)", { timeout: 40_000 }, async () => {
    const mode = `fps-e2e-${Date.now().toString(36)}`;
    const room = await (await clientOf(`solo3d-${Date.now()}`)).joinOrCreate(ARENA_3D_ROOM, arenaJoinOptions(mode, "smg"));
    const friend = await clientOf("a");
    const hosted = await friend.create(PRIVATE_ARENA_3D_ROOM, privateHostOptions(false, mode));
    const shots: Shot3dMsg[] = [];
    room.onMessage(SHOTS_MESSAGE, (message: unknown) => shots.push(...shots3dMsgSchema.parse(message)));
    room.onMessage(PING_MESSAGE, ({ id }: { id: number }) => room.send(PONG_MESSAGE, { id }));
    const seen = (of: typeof room) => arena3dStateSchema.safeParse(of.state?.toJSON?.()).data;
    try {
      await expect.poll(() => seen(hosted)?.roomCode).toBeTruthy();
      const found = await fetch(`${GAME_SERVER_HTTP}/api/rooms/${seen(hosted)!.roomCode}`, { headers: { authorization: `Bearer ${friend.auth.token}` } });
      expect(roomLookupResponseSchema.parse(await found.json())).toEqual({ roomId: hosted.roomId, mode: FPS_MODE });

      await expect.poll(() => seen(room)?.phase, { timeout: 20_000 }).toBe("playing");
      expect(Object.values(seen(room)!.players).filter((p) => p.bot)).toHaveLength(5);
      room.send(INPUT_MESSAGE, { seq: 1, move: { x: 0, z: 0 }, yaw: 0, pitch: 0, actions: Action3d.FIRE, viewTick: 0 });
      await expect.poll(() => shots.filter((shot) => shot.shooterId === room.sessionId).length).toBe(1);
      const { fps } = (await (await read("/stats")).json()) as { fps?: { ticks: number } };
      expect(fps?.ticks).toBeGreaterThan(0);
    } finally {
      await leave(room, hosted);
    }
  });

  it("lets nobody in without a game token (S5)", async () => {
    await expect(new Client(GAME_SERVER_WS).joinOrCreate(ARENA_ROOM, arenaJoinOptions())).rejects.toMatchObject({ code: GAME_TOKEN_REJECTED_CODE });
  });

  // With the real 10 s wait, 5 s countdown and 10 s of results, so this takes most of a minute.
  // Against production (E2E_GAME_SERVER_URL) it is a check, not the round between humans of R80-10-00.
  // In a private room without bots, so that the match is over once one of the two is out.
  it("plays a full match between two clients in a private room, from the code until the room is gone (S4, S5)", { timeout: 120_000 }, async () => {
    const a = await (await clientOf("a")).create(PRIVATE_ARENA_ROOM, privateHostOptions(false, played.mode));
    const { roomCode } = await stateOf(a);
    const friend = await clientOf("b");
    const lookUp = async () => (await fetch(`${GAME_SERVER_HTTP}/api/rooms/${roomCode}`, { headers: { authorization: `Bearer ${friend.auth.token}` } })).json();
    const { roomId, mode } = roomLookupResponseSchema.parse(await lookUp());
    expect({ roomId, mode }).toEqual({ roomId: a.roomId, mode: CORE_MODE });
    const b = await friend.joinById(roomId, privateJoinOptions(roomCode, "smg"));
    for (const room of [a, b]) room.onMessage(PING_MESSAGE, ({ id }: { id: number }) => room.send(PONG_MESSAGE, { id }));
    const closed = Promise.all([a, b].map((room) => new Promise<number>((resolve) => room.onLeave((code) => resolve(code)))));
    try {
      const phases: string[] = [];
      let last = await stateOf(a);
      const watch = (state: ArenaStateSnapshot) => {
        last = state;
        if (phases.at(-1) !== state.phase) phases.push(state.phase);
      };
      watch(last);
      a.onStateChange(() => watch(arenaStateSchema.parse(a.state.toJSON())));
      await expect.poll(() => last.phase, { timeout: 25_000 }).toBe("playing");
      const { matchId } = last;
      expect(matchId).not.toBe("");

      // The match has started: the code still exists, but no longer lets anybody in.
      expect(await lookUp()).toMatchObject({ error: "room_started" });

      // a walks up to b and shoots until b is out.
      for (let seq = 1; last.phase === "playing" && seq < 1_500; seq++) {
        const [me, target] = [last.players[a.sessionId]!, last.players[b.sessionId]!];
        const [dx, dy] = [target.x - me.x, target.y - me.y];
        const axis = (d: number) => (Math.abs(d) < 10 ? 0 : d > 0 ? 1 : -1);
        const near = Math.hypot(dx, dy) < 200;
        const move = near ? { x: 0, y: 0 } : { x: axis(dx), y: axis(dy) };
        a.send(INPUT_MESSAGE, { seq, move, aim: Math.atan2(dy, dx), actions: near ? 1 : 0, viewTick: last.serverTick });
        await sleep(1000 / 30);
      }
      expect(last.phase).toBe("ended");
      const endedAt = performance.now();
      expect(last.matchId).toBe(matchId);
      played.matchId = matchId;
      expect(last.scores[a.sessionId]).toMatchObject({ eliminations: 1, placement: 1 });
      expect(last.scores[b.sessionId]).toMatchObject({ eliminations: 0, placement: 2 });

      // The results stay for 10 s. Then the room stops, and with it the ticks a client sees.
      let lastTickAt = endedAt;
      a.onStateChange(() => void (lastTickAt = performance.now()));
      await expect.poll(() => performance.now() - lastTickAt, { timeout: 20_000 }).toBeGreaterThan(2_000);
      expect(lastTickAt - endedAt).toBeGreaterThan(9_000);
      expect(lastTickAt - endedAt).toBeLessThan(13_000);
      // A normal leave for both, not a lost connection. Render's proxy takes up to 30 s to close it.
      expect(await closed).toEqual([4000, 4000]);
      expect(phases.slice(0, 4)).toEqual(["waiting", "countdown", "playing", "ended"]);
    } finally {
      await leave(a, b);
    }
  });

  it("has recorded that match, and shows its guests as \"Guest\" (S6)", async () => {
    expect(played.matchId).not.toBe("");
    await expect.poll(async () => (await read(`/api/matches/${played.matchId}`)).status, { timeout: 10_000 }).toBe(200);
    const match = matchDetailSchema.parse(await (await read(`/api/matches/${played.matchId}`)).json());
    expect(match).toMatchObject({ mode: played.mode, endReason: "elimination" });
    expect(match.participants.map((p) => [p.name, p.username, p.placement, p.eliminations])).toEqual([["Guest", null, 1, 1], ["Guest", null, 2, 0]]);
    expect(match.participants.map((p) => p.weapon)).toEqual(["laser", "smg"]); // S7
    expect(match.participants.every((p) => p.ratingAfter !== null)).toBe(true);
    // Guests are not on the leaderboard.
    expect(leaderboardResponseSchema.parse(await (await read(`/api/leaderboard?mode=${played.mode}`)).json()).entries).toEqual([]);
  });

  it("reports how many are playing (S6)", async () => {
    for (const path of ["/stats", "/api/stats"]) expect(statsResponseSchema.safeParse(await (await read(path)).json()).success).toBe(true);
  });

  // Also run this against Render: its proxy may never pass on the close handshake (S2-T13).
  it("removes a kicked player for everyone else at once", { timeout: 15_000 }, async () => {
    const mode = `e2e-kick-${Date.now().toString(36)}`;
    const observer = await (await clientOf("a")).joinOrCreate(ARENA_ROOM, arenaJoinOptions(mode));
    const cheat = await (await clientOf("b")).joinOrCreate(ARENA_ROOM, arenaJoinOptions(mode));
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
      (await clientOf("a")).joinOrCreate(ARENA_ROOM, { ...arenaJoinOptions(), protocolVersion: PROTOCOL_VERSION + 1 }),
    ).rejects.toMatchObject({ code: PROTOCOL_MISMATCH_CODE, message: expect.stringMatching(/refresh/) });
  });

  // Last, because guest a is gone afterwards. Needs a server that runs with e2e/fake-github.mjs, as in CI. Production has the real GitHub.
  it.runIf(process.env.E2E_FAKE_GITHUB)("lets the winner keep match and rating when they sign in with GitHub, and puts them on the leaderboard (S6)", async () => {
    const login = `e2e-${Date.now().toString(36).slice(-8)}`;
    const start = await fetch(`${GAME_SERVER_HTTP}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", authorization: `Bearer ${await sessionOf("a")}` },
      body: JSON.stringify({ provider: "github", callbackURL: ORIGIN }),
    });
    const cookies = (res: Response) => res.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state")!;
    const back = await fetch(`${GAME_SERVER_HTTP}/api/auth/callback/github?code=${login}&state=${encodeURIComponent(state)}`, { redirect: "manual", headers: { cookie: cookies(start) } });
    expect(back.headers.get("location")).toBe(ORIGIN);
    const { user } = (await (await read("/api/auth/get-session", { cookie: cookies(back) })).json()) as { user: { username: string } };

    const profile = profileResponseSchema.parse(await (await read(`/api/users/${user.username}`)).json());
    expect(profile.name).toBe(login);
    expect(profile.ratings).toContainEqual({ mode: played.mode, matches: 1, rating: expect.any(Number) });
    const history = matchHistoryResponseSchema.parse(await (await read(`/api/users/${user.username}/matches`)).json());
    // Also matches that a left halfway in other tests.
    expect(history.matches.map((m) => m.matchId)).toContain(played.matchId);
    expect(profile.stats.matches).toBe(history.matches.length);
    for (const period of ["global", "weekly"]) {
      await expect.poll(async () => leaderboardResponseSchema.parse(await (await read(`/api/leaderboard?mode=${played.mode}&period=${period}`)).json()).entries).toMatchObject([{ rank: 1, username: user.username }]);
    }
  });
});
