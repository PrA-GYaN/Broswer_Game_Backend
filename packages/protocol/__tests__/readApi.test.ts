/** Sprint 6: parameters of the read APIs and the stored match. */
import { describe, expect, it } from "vitest";
import { GUEST_NAME, botDisplayName, leaderboardQuerySchema, matchDetailSchema, matchHistoryQuerySchema, usernameSchema } from "../src/index.js";

describe("query parameters", () => {
  it("have defaults", () => {
    expect(leaderboardQuerySchema.parse({})).toEqual({ mode: "ffa", period: "global", page: 1, limit: 20 });
    expect(leaderboardQuerySchema.parse({ mode: "duel", period: "weekly", page: "3", limit: "100" })).toEqual({ mode: "duel", period: "weekly", page: 3, limit: 100 });
    expect(matchHistoryQuerySchema.parse({})).toEqual({ limit: 20 });
  });
  it.each([{ limit: "101" }, { limit: "0" }, { limit: "-1" }, { limit: "1.5" }, { limit: "1e1" }, { limit: "" }, { limit: ["1", "2"] }, { page: "0" }, { period: "monthly" }, { mode: "FFA!" }, { sort: "x" }])("refuse %j", (query) =>
    expect(leaderboardQuerySchema.safeParse(query).success).toBe(false),
  );
  it.each(["x", "01980a3c-5e1f-4a2b-8c3d-4e5f60718293", ""])("refuse the cursor %j", (cursor) => expect(matchHistoryQuerySchema.safeParse({ cursor }).success).toBe(false));
  it("accept a username in any case", () => {
    expect(usernameSchema.parse("Nova-Prime-123456")).toBe("nova-prime-123456");
    for (const bad of ["", "-a", "a--b", "a b", "ä", "a".repeat(41), "../x"]) expect(usernameSchema.safeParse(bad).success).toBe(false);
  });
});

describe("a stored match", () => {
  const participant = { id: "0", name: GUEST_NAME, bot: false, username: null, weapon: "laser", placement: 1, score: 1, eliminations: 0, deaths: 0, damageDealt: 0, ratingBefore: null, ratingAfter: null };
  const detail = (more: object) => ({
    matchId: "01980a3c-5e1f-7a2b-8c3d-4e5f60718293",
    mode: "ffa",
    mapId: "arena-01",
    endReason: "abandoned",
    durationMs: 1,
    startedAt: "2026-12-28T10:00:00.000Z",
    endedAt: "2026-12-28T10:03:00.000Z",
    participants: [{ ...participant, ...more }],
  });
  it("labels bots, and never carries a user id", () => {
    expect(matchDetailSchema.safeParse(detail({})).success).toBe(true);
    expect(matchDetailSchema.safeParse(detail({ name: botDisplayName("Rook"), bot: true })).success).toBe(true);
    expect(matchDetailSchema.safeParse(detail({ name: "Rook", bot: true })).success).toBe(false);
    expect(matchDetailSchema.safeParse(detail({ userId: "u1" })).success).toBe(false);
  });
});
