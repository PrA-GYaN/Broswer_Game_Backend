/** Sprint 5: names, room codes, private room options and the match summary. */
import { describe, expect, it } from "vitest";
import {
  BOT_LABEL,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  ROOM_CODE_TTL_S,
  botDisplayName,
  displayNameSchema,
  matchSummarySchema,
  privateHostOptions,
  privateHostOptionsSchema,
  privateJoinOptions,
  privateJoinOptionsSchema,
  roomCodeSchema,
  roomSharePath,
} from "../src/index.js";

describe("display names (AUTH-06)", () => {
  it.each([
    ["Nova", "Nova"],
    ["  Nova \t  Prime ", "Nova Prime"],
    ["Ｎｏｖａ", "Nova"],
    ["x_X-99", "x_X-99"],
  ])("accepts %j as %j", (name, expected) => expect(displayNameSchema.parse(name)).toBe(expected));

  it.each([
    ["too short", "ab"],
    ["too short once the spaces are gone", "a     b".replace("b", "")],
    ["too long", "a".repeat(17)],
    ["a Cyrillic look-alike", "Nоva"],
    ["an accent", "Nóva"],
    ["a zero-width character", "No\u200bva"],
    ["the bot label", `${BOT_LABEL} Nova`],
    ["markup", "<b>Nova"],
    ["no letters", "12345"],
    ["not a string", 12345],
  ])("rejects a name that is or has %s", (_case, name) => expect(displayNameSchema.safeParse(name).success).toBe(false));
});

describe("room codes (ROOM-09)", () => {
  it("use 6 characters without look-alikes and work for 2 h", () => {
    expect([ROOM_CODE_LENGTH, ROOM_CODE_TTL_S]).toEqual([6, 7200]);
    expect(ROOM_CODE_ALPHABET).not.toMatch(/[01OIL]/);
    expect(new Set(ROOM_CODE_ALPHABET).size).toBe(ROOM_CODE_ALPHABET.length);
  });
  it("are accepted as people type them", () => {
    expect(roomCodeSchema.parse(" k7mpq2 ")).toBe("K7MPQ2");
    for (const bad of ["K7MPQ", "K7MPQ22", "K7MPQ0", "K7 PQ2", "", null]) expect(roomCodeSchema.safeParse(bad).success).toBe(false);
    expect(roomSharePath("K7MPQ2")).toBe("/play?room=K7MPQ2");
  });
});

describe("private room options (R50-08-00)", () => {
  it("are strict, and the host's and the guest's can't be mixed up", () => {
    expect(privateHostOptionsSchema.parse(privateHostOptions(false))).toMatchObject({ bots: false });
    expect(privateJoinOptionsSchema.parse(privateJoinOptions("k7mpq2"))).toMatchObject({ code: "K7MPQ2" });
    expect(privateHostOptionsSchema.safeParse({ ...privateHostOptions(true), code: "K7MPQ2" }).success).toBe(false);
    expect(privateJoinOptionsSchema.safeParse({ ...privateJoinOptions("K7MPQ2"), bots: true }).success).toBe(false);
  });
});

describe("match summary (GAME-10)", () => {
  const one = { id: "a", name: "Nova", bot: false, weapon: "laser", placement: 1, score: 1, eliminations: 0, deaths: 0, damageDealt: 0 };
  const summary = (participant: object) => ({
    matchId: "01980a3c-5e1f-7a2b-8c3d-4e5f60718293",
    mode: "ffa",
    mapId: "arena-01",
    endReason: "time",
    durationMs: 180_000,
    participants: [{ ...one, ...participant }],
  });
  it("labels bots, and only bots", () => {
    expect(matchSummarySchema.safeParse(summary({})).success).toBe(true);
    expect(matchSummarySchema.safeParse(summary({ name: botDisplayName("Rook"), bot: true })).success).toBe(true);
    expect(matchSummarySchema.safeParse(summary({ name: "Rook", bot: true })).success).toBe(false);
    expect(matchSummarySchema.safeParse(summary({ name: botDisplayName("Rook") })).success).toBe(false);
    expect(matchSummarySchema.safeParse(summary({ userId: "u1" })).success).toBe(false);
    for (const weapon of [undefined, "railgun"]) expect(matchSummarySchema.safeParse(summary({ weapon })).success).toBe(false);
  });
});
