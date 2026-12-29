/** Sprint 7: the weapon in every kind of join options, and the bullet messages. */
import { describe, expect, it } from "vitest";
import {
  WEAPONS,
  arenaJoinOptions,
  arenaJoinOptionsSchema,
  bulletEndMsgSchema,
  bulletStartMsgSchema,
  privateHostOptions,
  privateHostOptionsSchema,
  privateJoinOptions,
  privateJoinOptionsSchema,
  type BulletEnd,
  type BulletStart,
  type Weapon,
} from "../src/index.js";

describe("the weapon in the join options (GAME-11)", () => {
  const kinds = [
    ["public", arenaJoinOptionsSchema, (weapon?: Weapon) => arenaJoinOptions("ffa", weapon)],
    ["private, host", privateHostOptionsSchema, (weapon?: Weapon) => privateHostOptions(true, "ffa", weapon)],
    ["private, guest", privateJoinOptionsSchema, (weapon?: Weapon) => privateJoinOptions("K7MPQ2", weapon)],
  ] as const;
  it.each(kinds)("%s: any of the five or none, and nothing else", (_kind, schema, options) => {
    for (const weapon of WEAPONS) expect(schema.parse(options(weapon))).toMatchObject({ weapon });
    expect(schema.parse(options())).not.toHaveProperty("weapon");
    for (const weapon of ["railgun", "", "LASER", 1, null, ["laser"]]) expect(schema.safeParse({ ...options(), weapon }).success).toBe(false);
  });
});

describe("bullet messages (PRO-07)", () => {
  const start: BulletStart = { id: 1, shooterId: "a", weapon: "smg", x: 1.5, y: 2, angle: -3.2, tick: 9, headStart: 3 };
  const end: BulletEnd = { id: 1, tick: 12, reason: "hit", x: 90, y: 2, targetId: "b" };
  it("accept whole events", () => {
    expect(bulletStartMsgSchema.parse([start])).toEqual([start]);
    expect(bulletEndMsgSchema.parse([end, { ...end, reason: "range", targetId: null }])).toHaveLength(2);
  });
  it.each([{ weapon: "laser" }, { headStart: 4 }, { headStart: 0.5 }, { angle: Number.NaN }, { speed: 9 }, { id: -1 }])("reject a start with %j", (bad) => {
    expect(bulletStartMsgSchema.safeParse([{ ...start, ...bad }]).success).toBe(false);
  });
  it.each([{ reason: "gone" }, { targetId: undefined }, { x: Number.POSITIVE_INFINITY }, { damage: 5 }])("reject an end with %j", (bad) => {
    expect(bulletEndMsgSchema.safeParse([{ ...end, ...bad }]).success).toBe(false);
  });
});
