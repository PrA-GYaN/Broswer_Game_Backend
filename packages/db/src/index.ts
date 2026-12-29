/**
 * db: the Drizzle schema, migrations and queries (SRS §6, §9). Nothing outside
 * this package writes SQL.
 */
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

export * as schema from "./schema.js";
export { activeBan, banUser, findUsers, recordKick, recordKickOutcome, recordOutcome, recordRebuild, unbanUser, type Ban, type FoundUser } from "./moderation.js";
export { MIN_RATED_HUMANS, recordMatch, type MatchResult, type Rating, type RatingSystem, type ResultPlayer } from "./results.js";
export { withLeaderboardLock, type LeaderboardSource, type RatingEntry, type WeeklyScore } from "./leaderboards.js";
export { GUEST_LIFETIME_DAYS, deleteUnusedGuests, upgradeGuest, type CleanupResult } from "./guests.js";
export { assignMissingUsernames, newUsername } from "./usernames.js";
export { accountNames, findAccount, findMatch, matchHistory, playerProfile, type AccountName, type MatchSeat, type RecordedMatch } from "./profiles.js";
export { countPendingMigrations, runMigrations } from "./migrations.js";

export type Database = NodePgDatabase<typeof schema>;

/**
 * A query must never hang a join or a request: when the database doesn't answer,
 * these limits turn that into an error, and the caller refuses access.
 */
export const CONNECT_TIMEOUT_MS = 5_000;
export const QUERY_TIMEOUT_MS = 5_000;

export interface PoolOptions {
  readonly connectTimeoutMs?: number;
  readonly queryTimeoutMs?: number;
  /** Gets errors of idle connections, which would otherwise stop the process. */
  readonly onError?: (error: Error) => void;
}

export function createPool(databaseUrl: string, { connectTimeoutMs = CONNECT_TIMEOUT_MS, queryTimeoutMs = QUERY_TIMEOUT_MS, onError = () => {} }: PoolOptions = {}): pg.Pool {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: connectTimeoutMs, query_timeout: queryTimeoutMs });
  pool.on("error", onError);
  return pool;
}

export function createDatabase(pool: pg.Pool): Database {
  return drizzle(pool, { schema });
}

/** Round-trip check. */
export async function ping(pool: pg.Pool): Promise<boolean> {
  const res = await pool.query<{ ok: number }>("SELECT 1 AS ok");
  return res.rows[0]?.ok === 1;
}
