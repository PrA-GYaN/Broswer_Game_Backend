/** Access rules that need no server: tokens, names, codes, limits, secrets in logs (S5). */
import { createHmac } from "node:crypto";
import { ROOM_CODE_TTL_S } from "@pragyan0000/arena-protocol";
import { SignJWT, importPKCS8 } from "jose";
import { describe, expect, it, vi } from "vitest";
import { authorisePlayer, setAccess } from "../src/access/access.js";
import { checkDisplayName, guestName, nameFromProvider } from "../src/access/displayName.js";
import { CLOCK_TOLERANCE_S, GAME_TOKEN_TTL_S, createGameTokens } from "../src/access/gameToken.js";
import { HttpGate, RateLimiter, type GateEnv } from "../src/access/httpGate.js";
import { RoomCodes, randomRoomCode } from "../src/access/roomCodes.js";
import { createScrub } from "../src/access/scrub.js";
import { createLogger, setRootLogger } from "../src/logger.js";
import { scrubEvent } from "../src/sentry.js";
import { fakeCodeStore, newKeyPair, tokenEnv, tokenFor, useTestAccess } from "./access-helpers.js";

setRootLogger(createLogger({}, { write: () => undefined }));

const player = { userId: "u1", name: "Nova" };
const START = Date.UTC(2027, 0, 1);

describe("game tokens (AUTH-03 to AUTH-05, R80-08-00)", () => {
  const env = tokenEnv();
  const at = (ms: number, overrides = {}) => createGameTokens({ ...env, ...overrides }, () => ms);

  it("name the player, live 5 minutes, and carry kid and aud", async () => {
    const { token, expiresAt } = await at(START).issue(player);
    expect(await at(START).verify(token)).toEqual(player);
    expect(expiresAt.getTime() - START).toBe(300_000);
    const [header, claims] = token.split(".").slice(0, 2).map((part) => JSON.parse(Buffer.from(part, "base64url").toString()));
    expect(header).toEqual({ alg: "EdDSA", kid: "test", typ: "JWT" });
    expect(claims).toEqual({ sub: "u1", name: "Nova", aud: "game", iat: START / 1000, exp: START / 1000 + GAME_TOKEN_TTL_S });
  });

  it("are refused once expired, beyond a few seconds for clocks that differ (R85-07-00)", async () => {
    const { token } = await at(START).issue(player);
    const end = START + GAME_TOKEN_TTL_S * 1000;
    expect(await at(end + (CLOCK_TOLERANCE_S - 1) * 1000).verify(token)).toEqual(player);
    expect(await at(end + (CLOCK_TOLERANCE_S + 1) * 1000).verify(token)).toBeUndefined();
    expect(await at(START - 3_000).verify(token)).toEqual(player); // the issuer's clock is ahead
  });

  it("are refused when anything about them is wrong", async () => {
    const tokens = at(START);
    const { token } = await tokens.issue(player);
    const sign = async (header: object, claims: object, key = env.GAME_TOKEN_PRIVATE_KEY) =>
      new SignJWT({ sub: "u1", name: "Nova", aud: "game", iat: START / 1000, exp: START / 1000 + 60, ...claims })
        .setProtectedHeader({ alg: "EdDSA", kid: "test", ...header })
        .sign(await importPKCS8(`-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`, "EdDSA"));
    expect(await tokens.verify(await sign({}, {}))).toEqual(player);

    const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const body = b64({ sub: "u1", name: "Nova", aud: "game", iat: START / 1000, exp: START / 1000 + 60 });
    // The public key is no secret: a token "signed" with it as an HMAC password must not pass.
    const hs = `${b64({ alg: "HS256", kid: "test" })}.${body}`;
    const [h, p, s] = token.split(".");
    const bad: Record<string, unknown> = {
      missing: undefined,
      empty: "",
      "not a token": "abc.def.ghi",
      huge: "a".repeat(100_000),
      "signed with another key": await sign({}, {}, newKeyPair().privateKey),
      "for another audience": await sign({}, { aud: "website" }),
      "without an audience": await sign({}, { aud: undefined }),
      "with an unknown kid": await sign({ kid: "other" }, {}),
      "without a kid": await sign({ kid: undefined }, {}),
      "without an end": await sign({}, { exp: undefined }),
      "without a user": await sign({}, { sub: undefined }),
      unsigned: `${b64({ alg: "none", kid: "test" })}.${body}.`,
      "signed as HMAC": `${hs}.${createHmac("sha256", Buffer.from(env.GAME_TOKEN_PUBLIC_KEYS["test"]!, "base64")).update(hs).digest("base64url")}`,
      "with changed claims": `${h}.${b64({ ...JSON.parse(Buffer.from(p!, "base64url").toString()), sub: "admin" })}.${s}`,
    };
    for (const [what, value] of Object.entries(bad)) expect(await tokens.verify(value), what).toBeUndefined();
  });

  it("survive a key change: the old key is accepted until it is removed (AUTH-05, R80-09-00)", async () => {
    const [k1, k2] = [newKeyPair(), newKeyPair()];
    const old = createGameTokens(tokenEnv({ GAME_TOKEN_KID: "k1", GAME_TOKEN_PRIVATE_KEY: k1.privateKey, GAME_TOKEN_PUBLIC_KEYS: { k1: k1.publicKey } }));
    const both = createGameTokens(tokenEnv({ GAME_TOKEN_KID: "k2", GAME_TOKEN_PRIVATE_KEY: k2.privateKey, GAME_TOKEN_PUBLIC_KEYS: { k1: k1.publicKey, k2: k2.publicKey } }));
    const after = createGameTokens(tokenEnv({ GAME_TOKEN_KID: "k2", GAME_TOKEN_PRIVATE_KEY: k2.privateKey, GAME_TOKEN_PUBLIC_KEYS: { k2: k2.publicKey } }));
    const [oldToken, newToken] = [(await old.issue(player)).token, (await both.issue(player)).token];
    expect(await both.verify(oldToken)).toEqual(player);
    expect(await both.verify(newToken)).toEqual(player);
    expect(await after.verify(oldToken)).toBeUndefined();
    expect(await after.verify(newToken)).toEqual(player);
  });

  it("can't be set up with keys that don't belong together, and the error shows no key", () => {
    const other = newKeyPair();
    expect(() => createGameTokens({ ...env, GAME_TOKEN_PRIVATE_KEY: other.privateKey })).toThrow(/does not belong/);
    expect(() => createGameTokens({ ...env, GAME_TOKEN_PRIVATE_KEY: other.publicKey })).toThrow(expect.objectContaining({ message: expect.not.stringContaining(other.publicKey) }));
  });
});

describe("authorisePlayer (R40-07-00)", () => {
  it("refuses a missing token, a ban, and everyone when the ban can't be checked or nothing is set up", async () => {
    const { bans } = useTestAccess();
    expect(await authorisePlayer(await tokenFor("u1", "Nova"))).toEqual(player);
    await expect(authorisePlayer(undefined)).rejects.toMatchObject({ code: 401 });
    bans.set("u1", { reason: "secret note", expiresAt: null });
    await expect(authorisePlayer(await tokenFor("u1"))).rejects.toMatchObject({ code: 403, message: expect.not.stringContaining("secret note") });
    setAccess({ tokens: { verify: async () => player }, activeBan: async () => Promise.reject(new Error("connection refused")), roomCodes: { claim: async () => "" } });
    await expect(authorisePlayer("x")).rejects.toMatchObject({ code: 503 });
    setAccess(undefined);
    await expect(authorisePlayer("x")).rejects.toMatchObject({ code: 503 });
  });
});

describe("display names on the server (AUTH-06, R85-13-00)", () => {
  it.each(["fuck", "FuCk you", "f u c k", "f_u_c_k", "fuuuuck", "sh1t", "f.u.c.k", "ｆｕｃｋ", "my-f-u-c-k"])("refuses %j", (name) => expect(checkDisplayName(name).ok).toBe(false));
  it.each(["Nova", "Scunthorpe", "Mr Bass", "a b c Nova", "Dickens"])("accepts %j", (name) => expect(checkDisplayName(name)).toEqual({ ok: true, name }));

  it("makes allowed names for guests and from Google or GitHub accounts", () => {
    expect(checkDisplayName(guestName()).ok).toBe(true);
    expect(nameFromProvider("Zoë  Müller")).toBe("Zoe Muller");
    expect(nameFromProvider("A Very Long Name Indeed")).toBe("A Very Long Name");
    for (const name of ["明", "", "[BOT] Nova!!".replace("Nova", "fuck")]) expect(nameFromProvider(name)).toMatch(/^Player-\d{6}$/);
  });
});

describe("room codes (ROOM-09)", () => {
  it("are never given out twice: a code in use is replaced by another (R85-06-00)", async () => {
    const { redis, values } = fakeCodeStore();
    const generate = vi.fn().mockReturnValueOnce("AAAAAA").mockReturnValueOnce("AAAAAA").mockReturnValueOnce("BBBBBB").mockReturnValue("AAAAAA");
    const codes = new RoomCodes(redis, generate);
    expect([await codes.claim("r1"), await codes.claim("r2")]).toEqual(["AAAAAA", "BBBBBB"]);
    expect(await codes.find("AAAAAA")).toEqual({ roomId: "r1" });
    expect(await codes.find("CCCCCC")).toBe("unknown");
    values.delete("room:code:AAAAAA"); // its 2 hours are over
    expect(await codes.find("AAAAAA")).toBe("expired");
    values.set("room:code:AAAAAA", "r3");
    await expect(codes.claim("r4")).rejects.toThrow(/No free room code/);
  });

  it("are random, 6 characters long and kept for 2 hours", async () => {
    const set = vi.fn().mockResolvedValue("OK");
    await new RoomCodes({ set } as never).claim("r1");
    expect(set.mock.calls[0]).toEqual([expect.stringMatching(/^room:code:[2-9A-HJKMNP-Z]{6}$/), "r1", "EX", ROOM_CODE_TTL_S, "NX"]);
    expect(new Set(Array.from({ length: 200 }, randomRoomCode)).size).toBe(200);
  });
});

describe("the HTTP gate (R30-26-00, R30-27-00)", () => {
  const ENV: GateEnv = { ALLOWED_ORIGINS: ["https://play.example"], CLIENT_IP_HEADER: undefined, RATE_LIMIT_API_PER_MIN: 5, RATE_LIMIT_SIGN_IN_PER_MIN: 2, RATE_LIMIT_JOIN_PER_MIN: 3, RATE_LIMIT_TOKEN_PER_MIN: 1 };
  function gate(env: Partial<GateEnv> = {}) {
    const counts = new Map<string, number>();
    const redis = {
      multi: () => {
        let key = "";
        const chain = { incr: (k: string) => ((key = k), counts.set(k, (counts.get(k) ?? 0) + 1), chain), expire: () => chain, exec: async () => [[null, counts.get(key)]] };
        return chain;
      },
    };
    let now = START;
    const httpGate = new HttpGate(new RateLimiter(redis as never, { ...ENV, ...env }, () => now), { ...ENV, ...env });
    const ask = (path: string, headers: Record<string, string> = {}, address = "10.0.0.1", method = "GET") => httpGate.check(path, (name) => headers[name], address, method);
    return { ask, later: (ms: number) => void (now += ms) };
  }

  it("refuses other websites, before counting anything, and lets the allowed one and non-browsers in", async () => {
    const { ask } = gate();
    for (const origin of ["https://evil.example", "null", "https://play.example.evil.example", "http://play.example"]) {
      expect(await ask("/api/game-token", { origin })).toMatchObject({ status: 403, error: "origin_not_allowed" });
    }
    expect(await ask("/api/game-token", { origin: "https://play.example" })).toBeUndefined();
    expect(await ask("/api/game-token")).toBeUndefined();
  });

  it("limits each address and kind of request, until the next minute", async () => {
    const { ask, later } = gate();
    for (let i = 0; i < 3; i++) expect(await ask("/matchmake/joinOrCreate/arena")).toBeUndefined();
    later(20_000);
    expect(await ask("/api/rooms/K7MPQ2")).toMatchObject({ status: 429, error: "rate_limited", retryAfterS: 40 });
    expect(await ask("/matchmake/joinOrCreate/arena", {}, "10.0.0.2")).toBeUndefined();
    expect(await ask("/matchmake/reconnect/room")).toBeUndefined(); // coming back is not joining
    for (let i = 0; i < 2; i++) expect(await ask("/api/auth/sign-in/anonymous")).toBeUndefined();
    expect(await ask("/api/auth/sign-in/anonymous")).toMatchObject({ status: 429 });
    later(40_000);
    expect(await ask("/matchmake/joinOrCreate/arena")).toBeUndefined();
  });

  it("never limits /healthz", async () => {
    const { ask } = gate();
    for (let i = 0; i < 50; i++) expect(await ask("/healthz", { origin: "https://evil.example" })).toBeUndefined();
  });

  it("goes by the proxy's header only if configured and an address, and ignores X-Forwarded-For", async () => {
    const spoofed = gate();
    for (let i = 0; i < 5; i++) await spoofed.ask("/", { "x-forwarded-for": `1.1.1.${i}`, "cf-connecting-ip": `1.1.1.${i}` });
    expect(await spoofed.ask("/", { "x-forwarded-for": "2.2.2.2" })).toMatchObject({ status: 429 });
    const behindProxy = gate({ CLIENT_IP_HEADER: "cf-connecting-ip" });
    for (let i = 0; i < 9; i++) expect(await behindProxy.ask("/", { "cf-connecting-ip": `1.1.1.${i}` })).toBeUndefined();
    for (let i = 0; i < 5; i++) await behindProxy.ask("/", { "cf-connecting-ip": `nonsense ${i}` });
    expect(await behindProxy.ask("/", { "cf-connecting-ip": "nonsense" })).toMatchObject({ status: 429 });
  });

  it("refuses when Redis doesn't answer (R85-11-00)", async () => {
    const down = { multi: () => ({ incr: () => ({ expire: () => ({ exec: async () => Promise.reject(new Error("down")) }) }) }) };
    const httpGate = new HttpGate(new RateLimiter(down as never, ENV), ENV);
    expect(await httpGate.check("/api/game-token", () => undefined, "10.0.0.1")).toMatchObject({ status: 503, error: "unavailable" });
    expect(await httpGate.check("/healthz", () => undefined, "10.0.0.1")).toBeUndefined();
  });
});

describe("secrets in logs and error reports (R40-06-00)", () => {
  const secrets = { BETTER_AUTH_SECRET: "the-session-secret-of-this-server", GITHUB_CLIENT_SECRET: "gh-oauth-secret", REDIS_URL: "rediss://default:redispass@redis.example:6379" };

  it("never reach a log line, whoever logs them and wherever they are", async () => {
    const lines: string[] = [];
    const log = createLogger({ scrub: createScrub(secrets) }, { write: (line: string) => void lines.push(line) });
    const token = await tokenFor();
    const session = `${"a1B2".repeat(8)}.${"c3D4".repeat(10)}abc=`;
    log.info({ headers: { authorization: `Bearer ${token}`, cookie: `better-auth.session_token=${encodeURIComponent(session)}` } }, `ws /p/r?sessionId=s1&_authToken=${token}`);
    log.error({ err: new Error(`failed with ${secrets.GITHUB_CLIENT_SECRET} at ${secrets.REDIS_URL} and ${secrets.BETTER_AUTH_SECRET}`) }, `session ${session}`);
    log.info("postgres://arena:pgpass@db.example/arena");
    const all = lines.join("");
    for (const secret of [token, token.split(".")[2]!, session, encodeURIComponent(session), "a1B2".repeat(8), "gh-oauth-secret", "redispass", "pgpass", secrets.BETTER_AUTH_SECRET]) expect(all).not.toContain(secret);
    expect(all).toContain("sessionId=s1");
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
  });

  it("never reach Sentry, and neither do headers, cookies, bodies and queries", async () => {
    const token = await tokenFor();
    const event = scrubEvent(
      {
        type: undefined,
        message: `refused ${token}`,
        request: { url: `https://x.example/api/game-token?code=abc`, method: "POST", headers: { authorization: "Bearer x" }, cookies: { a: "b" }, data: "{}", query_string: "code=abc" },
        exception: { values: [{ value: `connect ${secrets.REDIS_URL}` }] },
        breadcrumbs: [{ data: { url: `wss://x.example/p/r?_authToken=${token}` } }],
      },
      createScrub(secrets),
    );
    expect(event.request).toEqual({ method: "POST", url: "https://x.example/api/game-token" });
    expect(JSON.stringify(event)).not.toMatch(/eyJ|redispass|Bearer x|code=abc/);
  });
});
