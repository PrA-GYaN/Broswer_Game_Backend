/** Recording into a real Postgres and Redis, and rebuilding the leaderboards (S6-T03, S6-T06, S6-T15). */
import { createDatabase, createPool, recordMatch, runMigrations, schema, upgradeGuest, type Database, type MatchResult } from "@arena/db";
import { startTestPostgres, startTestRedis, type TestService } from "@arena/db/testing";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runAdminCommand } from "../src/admin/commands.js";
import { createLogger } from "../src/logger.js";
import { runMaintenance } from "../src/maintenance.js";
import { isoWeek, readLeaderboard, rebuildLeaderboards, updateLeaderboards } from "../src/results/leaderboards.js";
import { ratingSystem } from "../src/results/ratings.js";
import { ResultRecorder } from "../src/results/recorder.js";
import { resultOf } from "./results-helpers.js";

let postgres: TestService;
let redisService: TestService;
let pool: ReturnType<typeof createPool>;
let db: Database;
let redis: Redis;
const log = createLogger({ level: "silent" });

beforeAll(async () => {
  [postgres, redisService] = await Promise.all([startTestPostgres(), startTestRedis()]);
  await runMigrations(postgres.url);
  pool = createPool(postgres.url);
  db = createDatabase(pool);
  // Its own Redis database, in case other test files use the same server.
  redis = new Redis(redisService.url, { db: 1 });
}, 180_000);
afterAll(async () => {
  redis?.disconnect();
  await pool?.end();
  await Promise.all([postgres?.stop(), redisService?.stop()]);
});
beforeEach(async () => void (await redis.flushdb()));

let users = 0;
async function newUser(isAnonymous = false): Promise<string> {
  const id = `u${++users}`;
  await db.insert(schema.user).values({ id, name: `Name ${id}`, email: `${id}@guest.invalid`, isAnonymous, username: isAnonymous ? null : `name-${id}` });
  return id;
}
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
/** Lowest score first. As numbers: Redis may write the same one in several ways. */
async function members(key: string): Promise<Array<[string, number]>> {
  const flat = await redis.zrange(key, 0, -1, "WITHSCORES");
  return flat.flatMap((value, i) => (i % 2 ? [] : [[value, Number(flat[i + 1])] as [string, number]]));
}
/** Everything on the leaderboards, with the expiry times. */
async function boards() {
  const keys = (await redis.keys("lb:*:*")).filter((k) => !k.startsWith("lb:applied:")).sort();
  return Object.fromEntries(await Promise.all(keys.map(async (key) => [key, [await members(key), await redis.expiretime(key)]] as const)));
}
const weeklyOf = async (userId: string, at = new Date()) => redis.zscore(`lb:weekly:ffa:${isoWeek(at).name}`, userId);
const ordinalOf = async (userId: string) => (await db.select().from(schema.playerRatings).where(eq(schema.playerRatings.userId, userId)))[0]?.ordinal;
const done = (recorder: ResultRecorder, results: MatchResult[]) => {
  for (const result of results) recorder.record(result);
};

describe("recording", () => {
  it("twice adds the weekly score once, and puts only accounts on the leaderboards (R80-01-00, R80-03-00)", async () => {
    const [a, b, guest] = [await newUser(), await newUser(), await newUser(true)];
    const result = resultOf([a, null, guest, b]);
    done(new ResultRecorder(db, redis, log), [result, result]);
    done(new ResultRecorder(db, redis, log), [result]); // another process
    await expect.poll(() => weeklyOf(b)).toBe("400");
    await updateLeaderboards(db, redis, [result.id]);
    expect(await boards()).toEqual({
      "lb:global:ffa": [[[b, await ordinalOf(b)], [a, await ordinalOf(a)]], -1],
      [`lb:weekly:ffa:${isoWeek(result.endedAt).name}`]: [[[a, 100], [b, 400]], (isoWeek(result.endedAt).end.getTime() + 30 * 86_400_000) / 1000],
    });
    const page = await readLeaderboard(redis, { mode: "ffa", period: "weekly", page: 1, limit: 1 });
    expect(page).toEqual({ total: 2, entries: [{ rank: 1, userId: b, score: 400 }] });
  });

  it("puts a lone human on the weekly leaderboard, without a rating (R80-02-00)", async () => {
    const a = await newUser();
    const result = resultOf([null, a, null]);
    await recordMatch(db, result, ratingSystem);
    await updateLeaderboards(db, redis, [result.id]);
    expect(await weeklyOf(a)).toBe("200");
    expect(await redis.exists("lb:global:ffa")).toBe(0);
  });

  it("makes up for a failure of Redis after the commit, exactly once (R80-06-00)", async () => {
    const [a, b] = [await newUser(), await newUser()];
    const result = resultOf([a, b]);
    let failures = 2;
    const flaky = new Proxy(redis, {
      get(target, name) {
        if (name === "pipeline" && failures-- > 0) throw new Error("Redis is away");
        const value = Reflect.get(target, name) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    done(new ResultRecorder(db, flaky, log), [result]);
    await expect.poll(() => weeklyOf(b), { timeout: 8_000 }).toBe("200");
    expect(await weeklyOf(a)).toBe("100");
    expect(Number(await redis.zscore("lb:global:ffa", a))).toBe(await ordinalOf(a));
  }, 15_000);

  it("counts a score for the week in which the match ended (R85-06-00)", async () => {
    const [a, b] = [await newUser(), await newUser()];
    const [lastWeek, longAgo] = [resultOf([a, b], { endedAt: daysAgo(7) }), resultOf([a, b], { endedAt: daysAgo(60) })];
    for (const m of [lastWeek, longAgo]) await recordMatch(db, m, ratingSystem);
    await updateLeaderboards(db, redis, [lastWeek.id, longAgo.id]);
    expect([await weeklyOf(a), await weeklyOf(a, daysAgo(7))]).toEqual([null, "100"]);
    expect((await redis.keys("lb:weekly:*")).length).toBe(1); // the other week has expired
  });
});

describe("a guest who becomes an account (R30-15-00)", () => {
  it.each([true, false])("gets each moved match counted once, if its update came first: %s", async (updatedFirst) => {
    const [guest, account, other] = [await newUser(true), await newUser(), await newUser()];
    const own = resultOf([account, other]);
    const played = resultOf([other, guest]);
    for (const m of [own, played]) await recordMatch(db, m, ratingSystem);
    await updateLeaderboards(db, redis, [own.id]);
    if (updatedFirst) await updateLeaderboards(db, redis, [played.id]);
    const moved = await upgradeGuest(db, guest, account);
    new ResultRecorder(db, redis, log).guestUpgraded(account, moved);
    await expect.poll(() => weeklyOf(account)).toBe("300");
    await updateLeaderboards(db, redis, [played.id]);
    await updateLeaderboards(db, redis, moved, account);
    expect(await weeklyOf(account)).toBe("300");
    expect(Number(await redis.zscore("lb:global:ffa", account))).toBe(await ordinalOf(account));
    expect(await redis.zscore("lb:global:ffa", guest)).toBeNull();
  });
});

describe("lb:rebuild (RES-07)", () => {
  it("restores the same members, scores and expiry times, removes what doesn't belong, and is logged (R80-05-00)", async () => {
    const accounts = [await newUser(), await newUser(), await newUser()];
    const guest = await newUser(true);
    const played = [resultOf([accounts[0]!, guest, accounts[1]!]), resultOf([accounts[2]!, accounts[0]!], { endedAt: daysAgo(8) }), resultOf([accounts[1]!, accounts[2]!, null], { mode: "duel" }), resultOf([accounts[1]!, accounts[0]!])];
    for (const m of played) {
      await recordMatch(db, m, ratingSystem);
      await updateLeaderboards(db, redis, [m.id]);
    }
    // The matches of the other tests are in the database too, and a rebuild brings them back.
    await rebuildLeaderboards(db, redis);
    const live = await boards();
    expect(Object.keys(live).length).toBeGreaterThanOrEqual(5);
    await redis.flushdb();
    await redis.zadd("lb:global:old-mode", 5, "somebody");
    const result = await runAdminCommand(["lb:rebuild", "--reason", "keys lost", "--by", "op"], db, redis);
    expect(result).toEqual({ ok: true, message: expect.stringMatching(/^Rebuilt 2 global and \d+ weekly/) });
    expect(await boards()).toEqual(live);
    const audit = await db.select().from(schema.adminAuditLog);
    expect(audit).toMatchObject([{ actor: "op", action: "lb:rebuild", details: { reason: "keys lost", outcome: "rebuilt", global: 2 } }]);
    // An update that was still being retried changes nothing any more.
    await updateLeaderboards(db, redis, played.map((m) => m.id));
    expect(await boards()).toEqual(live);
  });

  it("equals what live updates alone have made", async () => {
    const mode = "live-only";
    const accounts = [await newUser(), await newUser(), await newUser()];
    for (let i = 0; i < 6; i++) {
      const m = resultOf([accounts[i % 3]!, accounts[(i + 1) % 3]!], { mode });
      await recordMatch(db, m, ratingSystem);
      await updateLeaderboards(db, redis, [m.id]);
    }
    const ofMode = async () => Object.entries(await boards()).filter(([key]) => key.includes(mode));
    const live = await ofMode();
    expect(live).toHaveLength(2);
    await redis.flushdb();
    await rebuildLeaderboards(db, redis);
    expect(await ofMode()).toEqual(live);
  });

  it("while matches are being recorded counts each exactly once (R85-09-00)", async () => {
    const [a, b] = [await newUser(), await newUser()];
    const recorder = new ResultRecorder(db, redis, log);
    done(recorder, Array.from({ length: 12 }, () => resultOf([a, b], { mode: "busy" })));
    for (let i = 0; i < 4; i++) await rebuildLeaderboards(db, redis);
    const key = `lb:weekly:busy:${isoWeek(new Date()).name}`;
    await expect.poll(async () => [await redis.zscore(key, a), await redis.zscore(key, b)], { timeout: 10_000 }).toEqual(["1200", "2400"]);
    await rebuildLeaderboards(db, redis);
    expect([await redis.zscore(key, a), await redis.zscore(key, b)]).toEqual(["1200", "2400"]);
  }, 15_000);

  it("says how it is used", async () => {
    for (const args of [["lb:rebuild"], ["lb:rebuild", "extra", "--reason", "x", "--by", "op"]]) {
      expect(await runAdminCommand(args, db, redis)).toEqual({ ok: false, message: expect.stringContaining("Usage:") });
    }
  });
});

describe("maintenance", () => {
  it("cleans up once a day, whichever process asks (R30-17-00, R90-13-00)", async () => {
    const oldGuest = async () => {
      const id = await newUser(true);
      await db.update(schema.user).set({ createdAt: daysAgo(31) }).where(eq(schema.user.id, id));
      return id;
    };
    const exists = async (id: string) => (await db.select().from(schema.user).where(eq(schema.user.id, id))).length === 1;
    const first = await oldGuest();
    await Promise.all([runMaintenance(db, redis, log), runMaintenance(db, redis, log)]);
    const second = await oldGuest();
    await runMaintenance(db, redis, log);
    expect([await exists(first), await exists(second)]).toEqual([false, true]);
    await redis.del("maintenance:guest-cleanup"); // a day later
    await runMaintenance(db, redis, log);
    expect(await exists(second)).toBe(false);
  });
});
