import { describe, expect, it } from "vitest";
import {
  EnvValidationError,
  gameServerEnvSchema,
  parseEnv,
  resolveDrainBudget,
  webDeployEnvSchema,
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

  it("rejects an insecure game-server URL for deployed web builds (R85-03, SEC-01)", () => {
    expect(() =>
      parseEnv(webDeployEnvSchema, "web", { NEXT_PUBLIC_GAME_SERVER_URL: "ws://example.com" }),
    ).toThrow(/NEXT_PUBLIC_GAME_SERVER_URL/);
    expect(() => parseEnv(webDeployEnvSchema, "web", {})).toThrow(/NEXT_PUBLIC_GAME_SERVER_URL/);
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
