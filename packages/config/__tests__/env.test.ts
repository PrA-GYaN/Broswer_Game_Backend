import { describe, expect, it } from "vitest";
import {
  EnvValidationError,
  gameServerEnvSchema,
  parseEnv,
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
