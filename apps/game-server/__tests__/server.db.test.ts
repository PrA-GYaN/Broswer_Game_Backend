/**
 * The whole game server with a real Postgres and Redis (S5): sessions, sign-in,
 * tokens, bans, the admin commands, private room codes, limits and origins; and from
 * Sprint 6 guests who sign in, the read APIs and the live stats.
 */
import { createServer } from "node:net";
import { Client } from "@colyseus/sdk";
import { gameServerStartupSchema, parseEnv } from "@arena/config/env";
import { createDatabase, createPool, runMigrations, schema, type Database } from "@arena/db";
import { startTestPostgres, startTestRedis, type TestService } from "@arena/db/testing";
import {
  ARENA_ROOM,
  PRIVATE_ARENA_ROOM,
  apiErrorSchema,
  arenaJoinOptions,
  arenaStateSchema,
  gameTokenResponseSchema,
  leaderboardResponseSchema,
  matchDetailSchema,
  matchHistoryResponseSchema,
  privateHostOptions,
  privateJoinOptions,
  profileResponseSchema,
  roomLookupResponseSchema,
  statsResponseSchema,
} from "@pragyan0000/arena-protocol";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createScrub } from "../src/access/scrub.js";
import { runAdminCommand } from "../src/admin/commands.js";
import { createGameServer, type GameServerHandle } from "../src/app.js";
import { createLogger, setRootLogger } from "../src/logger.js";
import { resultOf } from "./results-helpers.js";
import { submitResult } from "../src/results/sink.js";
import "../e2e/fake-github.mjs";
import { newKeyPair } from "./access-helpers.js";

const SITE = "https://play.example";
const logs: string[] = [];
let postgres: TestService;
let redisService: TestService;
let redis: Redis;
let db: Database;
let pool: ReturnType<typeof createPool>;
let game: GameServerHandle;
let base: string;
let secrets: string[];

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

beforeAll(async () => {
  [postgres, redisService] = await Promise.all([startTestPostgres(), startTestRedis()]);
  await runMigrations(postgres.url);
  const keys = newKeyPair();
  const port = await freePort();
  const vars = {
    DATABASE_URL: postgres.url,
    REDIS_URL: redisService.url,
    BETTER_AUTH_SECRET: "a-secret-only-for-this-test-run-0123456789",
    BETTER_AUTH_URL: SITE,
    GOOGLE_CLIENT_ID: "google-id",
    GOOGLE_CLIENT_SECRET: "google-oauth-secret",
    GITHUB_CLIENT_ID: "github-id",
    GITHUB_CLIENT_SECRET: "github-oauth-secret",
    GAME_TOKEN_PRIVATE_KEY: keys.privateKey,
    GAME_TOKEN_KID: "k1",
    GAME_TOKEN_PUBLIC_KEYS: JSON.stringify({ k1: keys.publicKey }),
    ALLOWED_ORIGINS: SITE,
    CLIENT_IP_HEADER: "x-test-ip",
    RATE_LIMIT_TOKEN_PER_MIN: "6",
  };
  secrets = [vars.BETTER_AUTH_SECRET, vars.GOOGLE_CLIENT_SECRET, vars.GITHUB_CLIENT_SECRET, keys.privateKey];
  setRootLogger(createLogger({ level: "trace", scrub: createScrub(vars) }, { write: (line: string) => void logs.push(line) }));
  redis = new Redis(redisService.url);
  pool = createPool(postgres.url);
  db = createDatabase(pool);
  game = createGameServer(parseEnv(gameServerStartupSchema, "test", vars));
  await game.server.listen(port, "127.0.0.1");
  base = `http://127.0.0.1:${port}`;
}, 180_000);
afterAll(async () => {
  await game?.server.gracefullyShutdown(false);
  await pool?.end();
  redis?.disconnect();
  await Promise.all([postgres?.stop(), redisService?.stop()]);
});

let addresses = 0;
/** Every call comes from an address of its own, unless it names one. */
async function call(path: string, { method = "GET", session, body, headers = {} }: { method?: string; session?: string; body?: unknown; headers?: Record<string, string> } = {}) {
  const response = await fetch(base + path, {
    method,
    redirect: "manual",
    headers: {
      origin: SITE,
      "x-test-ip": `10.1.${Math.floor(++addresses / 250)}.${addresses % 250}`,
      ...(session ? { authorization: `Bearer ${session}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
  const text = await response.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tests check what is in it
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, headers: response.headers, json };
}
const post = (path: string, options: Parameters<typeof call>[1] = {}) => call(path, { method: "POST", body: {}, ...options });

async function guest(name?: string) {
  const signIn = await post("/api/auth/sign-in/anonymous");
  expect(signIn.status).toBe(200);
  const session = signIn.headers.get("set-auth-token")!;
  if (name) expect((await post("/api/auth/update-user", { session, body: { name } })).status).toBe(200);
  return { session, userId: signIn.json.user.id as string, name: name ?? (signIn.json.user.name as string) };
}
async function tokenOf(session: string): Promise<string> {
  const response = await post("/api/game-token", { session });
  expect(response.status).toBe(200);
  return gameTokenResponseSchema.parse(response.json).token;
}
/** An SDK client from an address of its own. */
function clientWith(token: string): Client {
  const client = new Client(base.replace("http", "ws"), { headers: { "x-test-ip": `10.2.0.${++addresses % 250}` } });
  client.auth.token = token;
  return client;
}
const admin = (...args: string[]) => runAdminCommand([...args, "--by", "op"], db, redis);
const audit = (userId: string) => db.select().from(schema.adminAuditLog).where(eq(schema.adminAuditLog.target, userId)).orderBy(schema.adminAuditLog.id);

describe("guests (AUTH-01, R80-07-00)", () => {
  it("get a session, an allowed name, a token, and into a room under that name", async () => {
    const { session, userId, name } = await guest();
    expect(name).toMatch(/^Guest-\d{6}$/);
    const room = await clientWith(await tokenOf(session)).joinOrCreate(ARENA_ROOM, arenaJoinOptions("e2e-guests"));
    await expect.poll(() => arenaStateSchema.safeParse(room.state.toJSON()).data?.players[room.sessionId]?.name).toBe(name);
    await room.leave();
    expect(logs.some((line) => line.includes(`"userId":"${userId}"`) && line.includes("player joined"))).toBe(true);
  });

  it("leave no address or device in the database", async () => {
    await guest();
    for (const row of await db.select().from(schema.session)) expect([row.ipAddress, row.userAgent]).toEqual([null, null]);
  });

  it("choose a name within the rules, which the next token carries (AUTH-06, R30-13-00)", async () => {
    const { session, userId } = await guest();
    for (const name of ["ab", "a".repeat(17), "Nоva", "f u c k", "[BOT] Nova", "<b>x</b>"]) {
      const refused = await post("/api/auth/update-user", { session, body: { name } });
      expect([refused.status, refused.json.code]).toEqual([400, "INVALID_DISPLAY_NAME"]);
    }
    expect((await post("/api/auth/update-user", { session, body: { name: "  Nova   Prime " } })).status).toBe(200);
    const [row] = await db.select().from(schema.user).where(eq(schema.user.id, userId));
    expect(row!.name).toBe("Nova Prime");
    const claims = JSON.parse(Buffer.from((await tokenOf(session)).split(".")[1]!, "base64url").toString());
    expect(claims).toMatchObject({ sub: userId, name: "Nova Prime", aud: "game" });
    expect(claims.exp - claims.iat).toBe(300);
  });
});

describe("Google and GitHub (AUTH-02)", () => {
  it.each([
    ["google", "https://accounts.google.com/", "google-id"],
    ["github", "https://github.com/login/oauth/authorize", "github-id"],
  ])("%s: starts the sign-in at the provider and comes back to the website's address", async (provider, start, clientId) => {
    const { session } = await guest();
    const { status, json } = await post("/api/auth/sign-in/social", { session, body: { provider, callbackURL: `${SITE}/play` } });
    expect(status).toBe(200);
    const url = new URL(json.url);
    expect(url.href.startsWith(start)).toBe(true);
    expect(url.searchParams.get("client_id")).toBe(clientId);
    expect(url.searchParams.get("redirect_uri")).toBe(`${SITE}/api/auth/callback/${provider}`);
  });

  it("never sends players to another website afterwards", async () => {
    const { status } = await post("/api/auth/sign-in/social", { body: { provider: "google", callbackURL: "https://evil.example/" } });
    expect(status).toBe(403);
  });
});

describe("POST /api/game-token (AUTH-03, R30-14-00)", () => {
  it("needs a valid session: none, a made-up one, an unsigned one and an expired one are refused", async () => {
    const { session, userId } = await guest();
    for (const wrong of [undefined, "nonsense", session.split(".")[0]!, `${session.slice(0, -4)}AAA=`]) {
      const refused = await post("/api/game-token", { session: wrong });
      expect([refused.status, apiErrorSchema.parse(refused.json).error]).toEqual([401, "unauthorized"]);
    }
    await db.update(schema.session).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.session.userId, userId));
    expect((await post("/api/game-token", { session })).status).toBe(401);
  });

  it("refuses a body it doesn't expect, or can't read (R30-25-00)", async () => {
    const { session } = await guest();
    expect((await post("/api/game-token", { session, body: { userId: "admin" } })).json.error).toBe("invalid_request");
    expect((await post("/api/game-token", { session, body: "{" })).status).toBe(400);
    expect((await call("/api/nothing")).json.error).toBe("not_found");
  });

  it("is limited per player, wherever they ask from (R80-12-00)", async () => {
    const { session } = await guest();
    for (let i = 0; i < 6; i++) await tokenOf(session);
    const refused = await post("/api/game-token", { session });
    expect([refused.status, refused.json.error]).toEqual([429, "rate_limited"]);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("bans and kicks by an operator (AUTH-11, AUTH-12, R80-13-00, R80-14-00)", () => {
  it("a ban removes the player from their match, and stops new tokens and tokens they already have", async () => {
    const cheat = await guest("Cheater One");
    const token = await tokenOf(cheat.session);
    const room = await clientWith(token).joinOrCreate(ARENA_ROOM, arenaJoinOptions("e2e-bans"));
    room.reconnection.enabled = false;
    const left = new Promise((resolve) => room.onLeave(resolve));
    const result = await admin("ban", "cheater one", "--reason", "aimbot");
    expect(result).toEqual({ ok: true, message: expect.stringMatching(/is banned for good\.\nRemoved from room /) });
    await left;
    await expect(clientWith(token).reconnect(room.reconnectionToken)).rejects.toThrow();
    await expect(clientWith(token).joinOrCreate(ARENA_ROOM, arenaJoinOptions("e2e-bans"))).rejects.toMatchObject({ code: 403 });
    const refused = await post("/api/game-token", { session: cheat.session });
    expect([refused.status, refused.json.error]).toEqual([403, "banned"]);
    expect(refused.json.message).not.toContain("aimbot");

    expect(await admin("ban", cheat.userId, "--reason", "again")).toEqual({ ok: false, message: expect.stringMatching(/already banned/) });
    expect((await admin("unban", cheat.userId, "--reason", "appeal")).ok).toBe(true);
    await tokenOf(cheat.session);
    expect((await audit(cheat.userId)).map((e) => [e.actor, e.action, e.details["reason"]])).toEqual([
      ["op", "ban", "aimbot"],
      ["op", "unban", "appeal"],
    ]);
  });

  it("a ban for some hours says until when", async () => {
    const { userId } = await guest();
    expect((await admin("ban", userId, "--reason", "x", "--hours", "24")).message).toMatch(/banned until 20/);
  });

  it("a kick through Redis ends the match only, and is logged with its outcome", async () => {
    const player = await guest("Kick Me");
    const client = clientWith(await tokenOf(player.session));
    const room = await client.joinOrCreate(ARENA_ROOM, arenaJoinOptions("e2e-kicks"));
    room.reconnection.enabled = false;
    const left = new Promise((resolve) => room.onLeave(resolve));
    expect(await admin("kick", player.userId, "--reason", "abuse")).toEqual({ ok: true, message: expect.stringContaining(`Removed from room ${room.roomId}`) });
    await left;
    await tokenOf(player.session); // not banned
    expect(await audit(player.userId)).toMatchObject([{ actor: "op", action: "kick", details: { reason: "abuse", outcome: "kicked", rooms: [room.roomId] } }]);
  });

  it("says what is wrong instead of doing something else (R85-10-00)", async () => {
    const { userId } = await guest();
    expect(await admin("kick", userId, "--reason", "x")).toEqual({ ok: false, message: expect.stringContaining("Not in any room") });
    expect(await admin("unban", userId, "--reason", "x")).toEqual({ ok: false, message: expect.stringContaining("is not banned") });
    expect(await admin("ban", "nobody-at-all", "--reason", "x")).toEqual({ ok: false, message: expect.stringContaining("No user") });
    await Promise.all([guest("Same Name"), guest("Same Name")]);
    expect(await admin("ban", "Same Name", "--reason", "x")).toEqual({ ok: false, message: expect.stringContaining("Several users") });
    for (const args of [["ban", userId], ["explode", userId, "--reason", "x"], ["kick", userId, "--reason", "x", "--hours", "2"], ["ban", userId, "--reason", "x", "--hours", "-1"], ["ban", userId, "--wat"]]) {
      expect(await admin(...args)).toEqual({ ok: false, message: expect.stringContaining("Usage:") });
    }
    expect((await audit(userId)).map((e) => e.details["outcome"])).toEqual(["not_connected"]);
  });
});

describe("private room codes over HTTP (R30-22-00, R80-10-00, R85-05-00)", () => {
  it("lead a second player into the room, and say why when they don't", async () => {
    const [host, friend] = [await tokenOf((await guest()).session), await tokenOf((await guest()).session)];
    const room = await clientWith(host).create(PRIVATE_ARENA_ROOM, privateHostOptions(true));
    await expect.poll(() => (room.state.toJSON() as { roomCode?: string }).roomCode).toBeTruthy();
    const code = (room.state.toJSON() as { roomCode: string }).roomCode;
    expect(await redis.ttl(`room:code:${code}`)).toBeGreaterThan(7_100);

    const look = (value: string, session = friend) => call(`/api/rooms/${value}`, { session });
    const found = await look(code.toLowerCase());
    const { roomId } = roomLookupResponseSchema.parse(found.json);
    const joined = await clientWith(friend).joinById(roomId, privateJoinOptions(code));
    expect(joined.roomId).toBe(room.roomId);

    expect((await call(`/api/rooms/${code}`)).status).toBe(401);
    const errorOf = async (value: string) => (await look(value)).json.error;
    expect(await errorOf("K7MP0L")).toBe("code_invalid");
    expect(await errorOf("222222")).toBe("code_unknown");
    await redis.set("room:code-used:333333", "1");
    expect(await errorOf("333333")).toBe("code_expired");
    await Promise.all([room.leave(), joined.leave()]);
    await expect.poll(() => errorOf(code), { timeout: 4_000 }).toBe("room_closed");
  });
});

describe("other websites (R30-27-00, R80-12-00)", () => {
  const evil = { origin: "https://evil.example" };

  it("are refused by the API, sign-in and matchmaking, and get no CORS header", async () => {
    for (const [method, path] of [["POST", "/api/game-token"], ["POST", "/api/auth/sign-in/anonymous"], ["POST", "/matchmake/joinOrCreate/arena"], ["OPTIONS", "/api/game-token"], ["GET", "/"]] as const) {
      const refused = await call(path, { method, headers: evil });
      expect([path, refused.status, refused.headers.get("access-control-allow-origin")]).toEqual([path, 403, null]);
    }
  });

  it("can't open a WebSocket either (R95-08-00)", async () => {
    const attempt = (origin: string) =>
      new Promise<number>((resolve) => {
        const socket = new WebSocket(`${base.replace("http", "ws")}/p/r?sessionId=x`, { origin });
        socket.on("unexpected-response", (_req, res) => resolve(res.statusCode!));
        socket.on("open", () => (socket.close(), resolve(101)));
        socket.on("error", () => undefined);
      });
    expect(await attempt("https://evil.example")).toBe(403);
    expect(await attempt(SITE)).toBe(101); // Colyseus then closes it: there is no such seat
  });

  it("while the allowed one gets exact CORS headers, also on a refusal and for the browser's question first", async () => {
    for (const response of [await post("/api/game-token"), await call("/api/auth/update-user", { method: "OPTIONS" }), await post("/matchmake/joinOrCreate/arena")]) {
      expect(response.headers.get("access-control-allow-origin")).toBe(SITE);
      expect(response.headers.get("access-control-allow-credentials")).toBe("true");
      expect(response.headers.get("access-control-expose-headers")).toContain("set-auth-token");
    }
  });
});

describe("limits over HTTP (R30-26-00)", () => {
  it("answer 429 per address, count in Redis, and never touch /healthz", async () => {
    const headers = { "x-test-ip": "10.9.9.9" };
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await post("/api/auth/sign-in/anonymous", { headers })).status);
    expect(codes).toEqual([...Array(10).fill(200), 429, 429]);
    expect((await redis.keys("ratelimit:sign-in:10.9.9.9:*")).length).toBeGreaterThan(0);
    const health = await Promise.all(Array.from({ length: 200 }, () => call("/healthz", { headers })));
    expect(health.every((h) => h.status === 200 && h.json.redis === true)).toBe(true);
  }, 20_000);

  it("break off a body over 16 KB", async () => {
    await expect(post("/api/auth/sign-in/anonymous", { body: { x: "x".repeat(200_000) } })).rejects.toThrow();
  });
});

/** Signs in with GitHub as `login`, starting from a guest's session. e2e/fake-github.mjs is GitHub. */
async function signInWithGitHub(login: string, session?: string) {
  const start = await post("/api/auth/sign-in/social", { ...(session ? { session } : {}), body: { provider: "github", callbackURL: `${SITE}/play` } });
  const cookiesOf = (headers: Headers) => headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
  const state = new URL(start.json.url).searchParams.get("state")!;
  const back = await call(`/api/auth/callback/github?code=${login}&state=${encodeURIComponent(state)}`, { headers: { cookie: cookiesOf(start.headers) } });
  const cookie = cookiesOf(back.headers);
  const who = await call("/api/auth/get-session", { headers: { cookie } });
  return { status: back.status, location: back.headers.get("location"), cookie, user: who.json?.user as { id: string; username: string; name: string } | undefined };
}
/** Of this run alone: leaderboards in a shared Redis outlive a run. */
const MODE = `e2e-run-${Date.now().toString(36)}`;
/** Hands in a finished match, as a room does, and waits until it is recorded. */
async function play(...players: Parameters<typeof resultOf>[0]) {
  const result = resultOf(players, { mode: MODE });
  submitResult(result);
  await expect.poll(async () => (await call(`/api/matches/${result.id}`)).status).toBe(200);
  return result;
}
const userExists = async (id: string) => (await db.select().from(schema.user).where(eq(schema.user.id, id))).length === 1;

describe("a guest who signs in with GitHub (AUTH-07, R80-07-00)", () => {
  it("finds matches and rating on the account, and the account on the leaderboards", async () => {
    const [player, other] = [await guest(), await guest()];
    const first = await play(player.userId, other.userId, null);
    const second = await play(other.userId, player.userId);
    const { status, location, user } = await signInWithGitHub("nova", player.session);
    expect([status, location]).toEqual([302, `${SITE}/play`]);
    expect(user!.username).toMatch(/^nova-\d{6}$/);
    expect(await userExists(player.userId)).toBe(false);

    const profile = profileResponseSchema.parse((await call(`/api/users/${user!.username.toUpperCase()}`)).json);
    expect(profile).toMatchObject({ username: user!.username, name: "nova", ratings: [{ mode: MODE, matches: 2 }], stats: { matches: 2, wins: 1, averagePlacement: 1.5 } });
    const history = matchHistoryResponseSchema.parse((await call(`/api/users/${user!.username}/matches`)).json);
    expect(history.matches.map((m) => m.matchId)).toEqual([second.id, first.id]);
    expect(history.nextCursor).toBeNull();
    for (const m of history.matches) expect(m.participants.find((p) => p.id === m.you)!.username).toBe(user!.username);

    for (const period of ["global", "weekly"]) {
      await expect.poll(async () => leaderboardResponseSchema.parse((await call(`/api/leaderboard?mode=${MODE}&period=${period}`)).json).entries.map((e) => e.username)).toEqual([user!.username]);
    }
    const [entry] = leaderboardResponseSchema.parse((await call(`/api/leaderboard?mode=${MODE}`)).json).entries;
    expect(entry).toEqual({ rank: 1, username: user!.username, name: "nova", score: profile.ratings[0]!.rating });
  });

  it("keeps the rating the account has, when they come back as another guest", async () => {
    const [player, other] = [await guest(), await guest()];
    const before = await signInWithGitHub("nova");
    const rating = async () => profileResponseSchema.parse((await call(`/api/users/${before.user!.username}`)).json).ratings;
    const kept = await rating();
    await play(player.userId, other.userId);
    const { user } = await signInWithGitHub("nova", player.session);
    expect(user!.id).toBe(before.user!.id);
    expect(await rating()).toEqual(kept);
    expect(profileResponseSchema.parse((await call(`/api/users/${user!.username}`)).json).stats.matches).toBe(3);
  });

  it("takes a ban along (R80-08-00)", async () => {
    const cheat = await guest();
    const start = await signInWithGitHub("cheater");
    expect((await admin("ban", cheat.userId, "--reason", "aimbot")).message).toContain("is banned for good");
    const { cookie, user } = await signInWithGitHub("cheater", cheat.session);
    expect(user!.id).toBe(start.user!.id);
    expect((await post("/api/game-token", { headers: { cookie } })).json.error).toBe("banned");
    expect(await userExists(cheat.userId)).toBe(false);
  });

  it("loses nothing when the move fails, and can try again (R80-09-00)", async () => {
    const player = await guest();
    const match = await play(player.userId, null);
    await pool.query("ALTER TABLE guest_links RENAME TO guest_links_gone");
    try {
      const failed = await signInWithGitHub("unlucky", player.session);
      expect(failed.status).toBe(500);
      expect(failed.user).toBeUndefined();
    } finally {
      await pool.query("ALTER TABLE guest_links_gone RENAME TO guest_links");
    }
    expect(await userExists(player.userId)).toBe(true);
    await tokenOf(player.session); // still signed in as the guest
    const { user } = await signInWithGitHub("unlucky", player.session);
    const history = matchHistoryResponseSchema.parse((await call(`/api/users/${user!.username}/matches`)).json);
    expect(history.matches.map((m) => m.matchId)).toEqual([match.id]);
  });

  it("can't be deleted while they have results (AUTH-08), and can't choose a username", async () => {
    const player = await guest();
    await play(player.userId, null);
    expect((await post("/api/auth/update-user", { session: player.session, body: { username: "admin" } })).status).toBe(400);
    expect((await post("/api/auth/delete-anonymous-user", { session: player.session })).status).toBe(500);
    expect(await userExists(player.userId)).toBe(true);
  });
});

describe("the read APIs (API-01 to API-04)", () => {
  it("show a match with bots labelled, guests as \"Guest\", and nobody's user id or address (R80-14-00, R40-04-00)", async () => {
    const [player, { user }] = [await guest("Secret Name"), await signInWithGitHub("vega")];
    const { id } = await play(user!.id, null, player.userId);
    const response = await call(`/api/matches/${id}`);
    const { participants } = matchDetailSchema.parse(response.json);
    expect(participants.map((p) => [p.name, p.bot, p.username])).toEqual([
      ["vega", false, user!.username],
      ["[BOT] Rook", true, null],
      ["Guest", false, null],
    ]);
    const all = [response, await call(`/api/users/${user!.username}`), await call(`/api/users/${user!.username}/matches`), await call(`/api/leaderboard?mode=${MODE}`)].map((r) => JSON.stringify(r.json)).join();
    for (const secret of [player.userId, user!.id, "Secret Name", "example.test"]) expect(all).not.toContain(secret);
    expect(response.headers.get("access-control-allow-origin")).toBe(SITE);
  });

  it("page through leaderboards and histories (R80-11-00, R80-13-00)", async () => {
    const accounts = await Promise.all(Array.from({ length: 23 }, async (_, i) => {
      const id = `page-${i}`;
      await db.insert(schema.user).values({ id, name: `Page ${i}`, username: id, email: `${id}@example.test` });
      return id;
    }));
    await redis.zadd("lb:global:e2e-paged", ...accounts.flatMap((id, i) => [i / 7, id]));
    const page = async (query: string) => leaderboardResponseSchema.parse((await call(`/api/leaderboard?mode=e2e-paged${query}`)).json);
    const first = await page("");
    expect([first.entries.length, first.total, first.limit]).toEqual([20, 23, 20]);
    expect(first.entries[0]).toEqual({ rank: 1, username: "page-22", name: "Page 22", score: 22 / 7 });
    expect((await page("&page=2")).entries.map((e) => e.rank)).toEqual([21, 22, 23]);
    expect((await page("&limit=100")).entries).toHaveLength(23);
    expect(await page("&page=9")).toMatchObject({ entries: [], total: 23 }); // R85-11-00
    expect(await page("&period=weekly")).toMatchObject({ entries: [], total: 0 });

    const played: string[] = [];
    for (let i = 0; i < 5; i++) played.unshift((await play("page-0", null)).id);
    const seen: string[] = [];
    for (let cursor = ""; ; ) {
      const { matches, nextCursor } = matchHistoryResponseSchema.parse((await call(`/api/users/page-0/matches?limit=2${cursor}`)).json);
      seen.push(...matches.map((m) => m.matchId));
      if (!nextCursor) break;
      cursor = `&cursor=${nextCursor}`;
    }
    expect(seen).toEqual(played);
  });

  it("refuse what isn't valid, and say what doesn't exist (R80-17-00, R85-12-00)", async () => {
    const { user } = await signInWithGitHub("vega");
    const foreign = await play((await guest()).userId, null);
    const unknown = "01980a3c-5e1f-7a2b-8c3d-4e5f60718293";
    const history = `/api/users/${user!.username}/matches`;
    for (const path of [
      "/api/leaderboard?limit=101",
      "/api/leaderboard?limit=0",
      "/api/leaderboard?page=x",
      "/api/leaderboard?period=monthly",
      "/api/leaderboard?mode=A%20B",
      "/api/leaderboard?mode=duel",
      "/api/leaderboard?mode=ffa&mode=duel",
      "/api/leaderboard?sort=name",
      "/api/users/a%20b",
      "/api/users/%E0%A4%A",
      "/api/matches/1",
      `${history}?cursor=1`,
      `${history}?cursor=${unknown}`,
      `${history}?cursor=${foreign.id}`,
      `${history}?limit=1000`,
    ]) {
      const { status, json } = await call(path);
      expect([path, status, apiErrorSchema.parse(json).error]).toEqual([path, 400, "invalid_request"]);
    }
    for (const path of ["/api/users/nobody-123456", "/api/users/nobody-123456/matches", `/api/matches/${unknown}`]) {
      const { status, json } = await call(path);
      expect([path, status, apiErrorSchema.parse(json).error]).toEqual([path, 404, "not_found"]);
    }
  });

  it("count towards the limit for the API (R40-05-00)", async () => {
    await call("/api/leaderboard", { headers: { "x-test-ip": "10.8.8.8" } });
    expect((await redis.keys("ratelimit:api:10.8.8.8:*")).length).toBeGreaterThan(0);
  });
});

describe("live stats (API-05, API-06, R80-15-00)", () => {
  it("count this process on /stats and all of them on /api/stats, which stays the same for 10 s", async () => {
    const read = async (path: string) => statsResponseSchema.parse((await call(path)).json);
    // Rooms of the tests before may still be closing.
    await expect.poll(() => read("/stats"), { timeout: 30_000, interval: 500 }).toEqual({ humans: 0, bots: 0, rooms: 0 });
    // Tick times only appear once a 3D match has been played.
    expect((await call("/stats")).json).toEqual({ humans: 0, bots: 0, rooms: 0 });
    await redis.del("stats:ccu");
    expect(await read("/api/stats")).toEqual({ humans: 0, bots: 0, rooms: 0 });
    const room = await clientWith(await tokenOf((await guest()).session)).joinOrCreate(ARENA_ROOM, arenaJoinOptions("e2e-stats"));
    expect(await read("/stats")).toEqual({ humans: 1, bots: 0, rooms: 1 });
    // Another process, and one that has stopped.
    await redis.set("stats:process:other", JSON.stringify({ humans: 3, bots: 4, rooms: 2 }), "EX", 15);
    await redis.sadd("stats:processes", "other", "stopped");
    expect(await read("/api/stats")).toEqual({ humans: 0, bots: 0, rooms: 0 });
    expect(await redis.ttl("stats:ccu")).toBeGreaterThan(0);
    expect(await redis.ttl("stats:ccu")).toBeLessThanOrEqual(10);
    await redis.del("stats:ccu"); // 10 s later
    expect(await read("/api/stats")).toEqual({ humans: 4, bots: 4, rooms: 3 });
    expect(await redis.sismember("stats:processes", "stopped")).toBe(0);
    // It reports itself for the others, with a time after which that no longer counts (R85-13-00).
    await expect.poll(async () => (await redis.mget(await redis.keys("stats:process:*"))).map((v) => JSON.parse(v!)), { timeout: 7_000 }).toContainEqual({ humans: 1, bots: 0, rooms: 1 });
    for (const key of await redis.keys("stats:process:*")) expect(await redis.ttl(key)).toBeGreaterThan(0);
    await room.leave();
  }, 45_000);
});

describe("everything the server has logged in this file (R40-06-00, R80-16-00)", () => {
  it("contains no token, session or secret", async () => {
    const { session } = await guest();
    const token = await tokenOf(session);
    await (await clientWith(token).joinOrCreate(ARENA_ROOM, arenaJoinOptions("e2e-logs"))).leave();
    const all = logs.join("");
    expect(all.length).toBeGreaterThan(1_000);
    for (const secret of [...secrets, token, session, session.split(".")[0]!]) expect(all).not.toContain(secret);
    expect(all).not.toMatch(/eyJ[\w-]+\./);
  });
});

// Last: it takes the databases away.
describe("without Postgres or Redis nobody gets in (R40-07-00, R85-11-00)", () => {
  it("refuses tokens and joins while the database is down, and answers /healthz", async () => {
    const { session } = await guest();
    const token = await tokenOf(session);
    await pool.query(`ALTER TABLE bans RENAME TO bans_gone`);
    try {
      const refused = await post("/api/game-token", { session });
      expect([refused.status, refused.json.error]).toEqual([503, "unavailable"]);
      await expect(clientWith(token).joinOrCreate(ARENA_ROOM, arenaJoinOptions())).rejects.toMatchObject({ code: 503 });
      expect((await call("/healthz")).status).toBe(200);
    } finally {
      await pool.query(`ALTER TABLE bans_gone RENAME TO bans`);
    }
    await tokenOf(session);
  });
});
