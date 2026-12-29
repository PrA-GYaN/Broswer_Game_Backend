import { describe, expect, it } from "vitest";
import {
  EnvValidationError,
  gameServerEnvSchema,
  gameServerStartupSchema,
  parseEnv,
  regionFrom,
  resolveDrainBudget,
} from "../src/env.js";

// Not real keys, only the right shape.
const PUBLIC = `MCowBQYDK2VwAyEA${"A".repeat(43)}=`;
const PRIVATE = `MC4CAQAwBQYDK2VwBCIEI${"B".repeat(43)}`;
const valid = {
  REDIS_URL: "redis://localhost:6379",
  DATABASE_URL: "postgres://arena@localhost/arena",
  BETTER_AUTH_SECRET: "s".repeat(32),
  BETTER_AUTH_URL: "http://localhost:2567",
  GAME_TOKEN_PRIVATE_KEY: PRIVATE,
  GAME_TOKEN_KID: "k1",
  GAME_TOKEN_PUBLIC_KEYS: JSON.stringify({ k1: PUBLIC }),
  ALLOWED_ORIGINS: "http://localhost:3000",
};

describe("parseEnv", () => {
  it("applies defaults for a valid game-server env", () => {
    const env = parseEnv(gameServerEnvSchema, "game-server", valid);
    expect(env.PORT).toBe(2567);
    expect(env.NODE_ENV).toBe("development");
  });

  it("names every missing variable in one error (R85-01)", () => {
    try {
      parseEnv(gameServerEnvSchema, "game-server", { REDIS_URL: "" });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(EnvValidationError);
      const msg = (err as Error).message;
      expect(msg).toContain("REDIS_URL");
      expect(msg).toContain("DATABASE_URL");
    }
  });
});

describe("SENTRY_DSN", () => {
  const base = valid;

  it("is optional, and an empty value counts as unset", () => {
    expect(parseEnv(gameServerEnvSchema, "game-server", { ...base, SENTRY_DSN: "" }).SENTRY_DSN).toBeUndefined();
  });

  it("rejects a value that is not a URL", () => {
    expect(() => parseEnv(gameServerEnvSchema, "game-server", { ...base, SENTRY_DSN: "not a dsn" })).toThrow(
      /SENTRY_DSN: must be a URL/,
    );
  });
});

describe("INTERP_DELAY (S3-T06)", () => {
  const parse = (INTERP_DELAY?: string) =>
    parseEnv(gameServerEnvSchema, "game-server", { ...valid, INTERP_DELAY })
      .INTERP_DELAY;

  it("defaults to 120 ms, also when empty, and takes any non-negative number", () => {
    expect(parse()).toBe(120);
    expect(parse("")).toBe(120);
    expect(parse("0")).toBe(0);
    expect(parse("87.5")).toBe(87.5);
  });

  it.each(["-1", "fast", "Infinity"])("rejects %s", (value) => {
    expect(() => parse(value)).toThrow(/INTERP_DELAY/);
  });
});

describe("REGION (S4-T12)", () => {
  const region = (vars: Record<string, string>) =>
    regionFrom(parseEnv(gameServerEnvSchema, "game-server", { ...valid, ...vars }));

  it("wins over Fly's own variable, and falls back to local when unset or empty", () => {
    expect(region({ REGION: "singapore", FLY_REGION: "syd" })).toBe("singapore");
    expect(region({ FLY_REGION: "syd" })).toBe("syd");
    expect(region({ REGION: "" })).toBe("local");
    expect(region({})).toBe("local");
  });
});

describe("LOG_LEVEL", () => {
  const base = valid;

  it("is optional, and an empty value counts as unset", () => {
    expect(parseEnv(gameServerEnvSchema, "game-server", base).LOG_LEVEL).toBeUndefined();
    expect(parseEnv(gameServerEnvSchema, "game-server", { ...base, LOG_LEVEL: "" }).LOG_LEVEL).toBeUndefined();
  });

  it("accepts a Pino level and rejects anything else", () => {
    expect(parseEnv(gameServerEnvSchema, "game-server", { ...base, LOG_LEVEL: "debug" }).LOG_LEVEL).toBe("debug");
    expect(() => parseEnv(gameServerEnvSchema, "game-server", { ...base, LOG_LEVEL: "verbose" })).toThrow(/LOG_LEVEL/);
  });
});

describe("resolveDrainBudget (R85-04)", () => {
  it("accepts 210-300 s without warning", () => {
    expect(resolveDrainBudget("240")).toEqual({ seconds: 240 });
  });
  it("falls back to the Fly default with a warning when unsupported", () => {
    const r = resolveDrainBudget("900");
    expect(r.seconds).toBe(5);
    expect(r.warning).toMatch(/maximum/);
  });
  it("falls back when unset", () => {
    expect(resolveDrainBudget(undefined).seconds).toBe(5);
  });
});

describe("access settings (S5)", () => {
  const parse = (vars: Record<string, string> = {}) => parseEnv(gameServerStartupSchema, "game-server", { ...valid, ...vars });

  it("requires every variable that access control needs", () => {
    for (const name of ["BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "GAME_TOKEN_PRIVATE_KEY", "GAME_TOKEN_KID", "GAME_TOKEN_PUBLIC_KEYS", "ALLOWED_ORIGINS"]) {
      expect(() => parse({ [name]: "" })).toThrow(new RegExp(`${name}: is required`));
    }
  });

  it("reads keys as PEM, with real or written line breaks, or as the base64 body", () => {
    const pem = (body: string, kind: string, eol: string) => [`-----BEGIN ${kind} KEY-----`, body, `-----END ${kind} KEY-----`, ""].join(eol);
    for (const eol of ["\n", "\\n"]) {
      const env = parse({ GAME_TOKEN_PRIVATE_KEY: pem(PRIVATE, "PRIVATE", eol), GAME_TOKEN_PUBLIC_KEYS: JSON.stringify({ k1: pem(PUBLIC, "PUBLIC", eol) }) });
      expect([env.GAME_TOKEN_PRIVATE_KEY, env.GAME_TOKEN_PUBLIC_KEYS]).toEqual([PRIVATE, { k1: PUBLIC }]);
    }
  });

  it("needs the current key among the public ones, and never repeats a wrong value", () => {
    expect(() => parse({ GAME_TOKEN_KID: "k2" })).toThrow(/GAME_TOKEN_KID/);
    for (const bad of [PRIVATE, "[]", "{}", JSON.stringify([PRIVATE]), JSON.stringify({ k1: "short" })]) {
      expect(() => parse({ GAME_TOKEN_PUBLIC_KEYS: bad })).toThrow(expect.not.objectContaining({ message: expect.stringContaining(PRIVATE) }));
    }
  });

  it("takes whole origins only", () => {
    expect(parse({ ALLOWED_ORIGINS: "https://a.example, http://localhost:3000" }).ALLOWED_ORIGINS).toEqual(["https://a.example", "http://localhost:3000"]);
    for (const bad of ["*", "https://a.example/", "a.example", "https://a.example/play"]) expect(() => parse({ ALLOWED_ORIGINS: bad })).toThrow(/ALLOWED_ORIGINS/);
  });

  it("wants both halves of an OAuth app, or neither", () => {
    expect(parse().GOOGLE_CLIENT_ID).toBeUndefined();
    expect(() => parse({ GITHUB_CLIENT_ID: "id" })).toThrow(/GITHUB_CLIENT_SECRET: is required when/);
    expect(parse({ GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret" }).GITHUB_CLIENT_ID).toBe("id");
  });

  it("keeps the 3D mode off unless it says on", () => {
    for (const off of [undefined, "", "off"]) expect(parse(off === undefined ? {} : { FPS_BOT_MATCH: off }).FPS_BOT_MATCH).toBe("off");
    expect(parse({ FPS_BOT_MATCH: "on" }).FPS_BOT_MATCH).toBe("on");
    expect(() => parse({ FPS_BOT_MATCH: "true" })).toThrow(/FPS_BOT_MATCH/);
  });

  it("has defaults for the limits and the bots, and rejects nonsense", () => {
    expect(parse()).toMatchObject({ RATE_LIMIT_API_PER_MIN: 120, RATE_LIMIT_JOIN_PER_MIN: 30, BOT_DIFFICULTY: "normal", GAME_TOKEN_AUDIENCE: "game" });
    expect(() => parse({ RATE_LIMIT_API_PER_MIN: "0" })).toThrow(/RATE_LIMIT_API_PER_MIN/);
    expect(() => parse({ BOT_DIFFICULTY: "insane" })).toThrow(/BOT_DIFFICULTY/);
  });
});
