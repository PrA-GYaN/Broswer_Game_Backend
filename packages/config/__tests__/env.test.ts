import { describe, expect, it } from "vitest";
import {
  EnvValidationError,
  gameServerEnvSchema,
  parseEnv,
  regionFrom,
  resolveDrainBudget,
} from "../src/env.js";

describe("parseEnv", () => {
  it("applies defaults for a valid game-server env", () => {
    const env = parseEnv(gameServerEnvSchema, "game-server", {
      REDIS_URL: "redis://localhost:6379",
      DATABASE_URL: "postgres://arena:arena@localhost:5432/arena",
    });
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
  const base = { REDIS_URL: "redis://localhost:6379", DATABASE_URL: "postgres://arena@localhost/arena" };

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
    parseEnv(gameServerEnvSchema, "game-server", { REDIS_URL: "redis://localhost:6379", DATABASE_URL: "postgres://arena@localhost/arena", INTERP_DELAY })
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
    regionFrom(parseEnv(gameServerEnvSchema, "game-server", { REDIS_URL: "redis://localhost:6379", DATABASE_URL: "postgres://arena@localhost/arena", ...vars }));

  it("wins over Fly's own variable, and falls back to local when unset or empty", () => {
    expect(region({ REGION: "singapore", FLY_REGION: "syd" })).toBe("singapore");
    expect(region({ FLY_REGION: "syd" })).toBe("syd");
    expect(region({ REGION: "" })).toBe("local");
    expect(region({})).toBe("local");
  });
});

describe("LOG_LEVEL", () => {
  const base = { REDIS_URL: "redis://localhost:6379", DATABASE_URL: "postgres://arena@localhost/arena" };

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
