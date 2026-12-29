/**
 * The leaderboards in Redis (RES-03, RES-04, RES-07, SRS §9.3, ADR-007). Everything here
 * is derived from Postgres and can be rebuilt from it.
 *
 *   lb:global:{mode}            sorted set: user id → rating ordinal
 *   lb:weekly:{mode}:{isoWeek}  sorted set: user id → sum of the week's match scores.
 *                               Expires 30 days after the week has ended
 *   lb:applied:{matchId}        set: the users whose score of this match is in the weekly
 *                               leaderboard already
 *
 * All writes happen under one database lock, so no write can overwrite a newer one, and
 * a rebuild and a running match don't get in each other's way.
 */
import { withLeaderboardLock, type Database, type RatingEntry, type WeeklyScore } from "@arena/db";
import type { LeaderboardPeriod } from "@pragyan0000/arena-protocol";
import type { ChainableCommander, Redis } from "ioredis";

const DAY_MS = 86_400_000;
const WEEKLY_KEPT_MS = 30 * DAY_MS;
/** Far longer than any update is retried. */
const APPLIED_TTL_S = 8 * 24 * 3600;

/** The ISO week a moment is in: Monday to Sunday, UTC. */
export function isoWeek(at: Date): { readonly name: string; readonly start: Date; readonly end: Date } {
  const day = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  const start = day - ((at.getUTCDay() + 6) % 7) * DAY_MS;
  // A week belongs to the year its Thursday is in.
  const year = new Date(start + 3 * DAY_MS).getUTCFullYear();
  const number = 1 + Math.floor((start + 3 * DAY_MS - Date.UTC(year, 0, 1)) / (7 * DAY_MS));
  return { name: `${year}-W${String(number).padStart(2, "0")}`, start: new Date(start), end: new Date(start + 7 * DAY_MS) };
}

const globalKey = (mode: string) => `lb:global:${mode}`;
const weeklyKey = (mode: string, at: Date) => `lb:weekly:${mode}:${isoWeek(at).name}`;
const appliedKey = (matchId: string) => `lb:applied:${matchId}`;
/** Unix time in seconds. */
const weeklyExpiry = (at: Date) => (isoWeek(at).end.getTime() + WEEKLY_KEPT_MS) / 1000;
/** Weeks before this one have expired. */
const oldestKept = () => isoWeek(new Date(Date.now() - WEEKLY_KEPT_MS)).start;

/** Marks each user's score as applied and adds it, both or neither. Those already marked are left out. */
const ADD_WEEKLY_SCORES = `
for i = 3, #ARGV, 2 do
  if redis.call('SADD', KEYS[1], ARGV[i]) == 1 then redis.call('ZINCRBY', KEYS[2], ARGV[i + 1], ARGV[i]) end
end
redis.call('EXPIRE', KEYS[1], ARGV[1])
redis.call('EXPIREAT', KEYS[2], ARGV[2])
return 1`;

/** Runs a pipeline or transaction, and rejects if any of its commands failed. */
async function run(commands: ChainableCommander): Promise<unknown[]> {
  if (commands.length === 0) return [];
  const results = await commands.exec();
  if (!results) throw new Error("The Redis transaction was not carried out.");
  return results.map(([error, value]) => {
    if (error) throw error;
    return value;
  });
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/**
 * Brings the leaderboards up to date with these recorded matches: for every account in
 * them, or only for `userId`. Can be repeated: a weekly score is added once for each match
 * and user, and a rating is set to what it is now.
 */
export async function updateLeaderboards(db: Database, redis: Redis, matchIds: readonly string[], userId?: string): Promise<void> {
  await withLeaderboardLock(db, async (source) => {
    const scores = await source.scores({ since: oldestKept(), matchIds, ...(userId === undefined ? {} : { userId }) });
    const ratings = await source.ratings(userId === undefined ? [...new Set(scores.map((s) => s.userId))] : [userId]);
    const commands = redis.pipeline();
    for (const { mode, userId: member, ordinal } of ratings) commands.zadd(globalKey(mode), ordinal, member);
    for (const [matchId, players] of groupBy(scores, (s) => s.matchId)) {
      const { mode, endedAt } = players[0]!;
      commands.eval(ADD_WEEKLY_SCORES, 2, appliedKey(matchId), weeklyKey(mode, endedAt), APPLIED_TTL_S, weeklyExpiry(endedAt), ...players.flatMap((p) => [p.userId, p.score]));
    }
    await run(commands);
  });
}

const CHUNK = 500;
function* chunks<T>(items: readonly T[]): Generator<T[]> {
  for (let i = 0; i < items.length; i += CHUNK) yield items.slice(i, i + CHUNK);
}

/**
 * Recreates every leaderboard from Postgres. Readers see the old ones until the new ones
 * are complete. Returns how many there are.
 */
export async function rebuildLeaderboards(db: Database, redis: Redis): Promise<{ global: number; weekly: number }> {
  return withLeaderboardLock(db, async (source) => {
    const ratings = groupBy<RatingEntry>(await source.ratings(), (r) => globalKey(r.mode));
    const scores = await source.scores({ since: oldestKept() });
    const weeks = groupBy<WeeklyScore>(scores, (s) => weeklyKey(s.mode, s.endedAt));
    const temporary = (key: string) => `lb:building:${key}`;

    for (const [key, entries] of ratings) {
      await run(redis.pipeline().del(temporary(key)));
      for (const chunk of chunks(entries)) await run(redis.pipeline().zadd(temporary(key), ...chunk.flatMap((r) => [r.ordinal, r.userId])).expire(temporary(key), 3600));
    }
    for (const [key, entries] of weeks) {
      const totals = new Map<string, number>();
      for (const { userId, score } of entries) totals.set(userId, (totals.get(userId) ?? 0) + score);
      await run(redis.pipeline().del(temporary(key)));
      for (const chunk of chunks([...totals])) await run(redis.pipeline().zadd(temporary(key), ...chunk.flatMap(([userId, total]) => [total, userId])).expireat(temporary(key), weeklyExpiry(entries[0]!.endedAt)));
    }
    // An update still being retried must find these scores applied. If the rebuild fails after
    // this, it has to be run again: the command says so.
    for (const chunk of chunks([...groupBy(scores, (s) => s.matchId)])) {
      const commands = redis.pipeline();
      for (const [matchId, players] of chunk) commands.sadd(appliedKey(matchId), ...players.map((p) => p.userId)).expire(appliedKey(matchId), APPLIED_TTL_S);
      await run(commands);
    }

    const swap = redis.multi();
    for (const key of [...(await keysLike(redis, "lb:global:*")), ...(await keysLike(redis, "lb:weekly:*"))]) if (!ratings.has(key) && !weeks.has(key)) swap.del(key);
    for (const key of ratings.keys()) swap.rename(temporary(key), key).persist(key);
    for (const key of weeks.keys()) swap.rename(temporary(key), key);
    await run(swap);
    return { global: ratings.size, weekly: weeks.size };
  });
}

async function keysLike(redis: Redis, pattern: string): Promise<string[]> {
  const found = new Set<string>();
  for (let cursor = "0"; ; ) {
    const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 500);
    for (const key of keys) found.add(key);
    if (next === "0") return [...found];
    cursor = next;
  }
}

export interface LeaderboardPage {
  readonly total: number;
  readonly entries: ReadonlyArray<{ readonly rank: number; readonly userId: string; readonly score: number }>;
}

/** One page, from 1. Weekly: the week that is running now. */
export async function readLeaderboard(redis: Redis, { mode, period, page, limit }: { mode: string; period: LeaderboardPeriod; page: number; limit: number }): Promise<LeaderboardPage> {
  const key = period === "global" ? globalKey(mode) : weeklyKey(mode, new Date());
  const first = (page - 1) * limit;
  const [total, flat] = (await run(redis.multi().zcard(key).zrevrange(key, first, first + limit - 1, "WITHSCORES"))) as [number, string[]];
  const entries = [];
  for (let i = 0; i < flat.length; i += 2) entries.push({ rank: first + i / 2 + 1, userId: flat[i]!, score: Number(flat[i + 1]) });
  return { total, entries };
}
