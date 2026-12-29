/** What the Redis leaderboards are made of (RES-03, RES-07, ADR-007). Accounts only. */
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import type { Database } from "./index.js";
import { matches, matchPlayers, playerRatings, user } from "./schema.js";
import { transaction } from "./transaction.js";

/** Any number, the same for everyone who writes the leaderboards. */
const LEADERBOARD_LOCK = 7_205_002;
/** The holder also talks to Redis while it has the lock. */
const LOCK_IDLE_MS = 60_000;

export interface WeeklyScore {
  readonly matchId: string;
  readonly mode: string;
  /** Decides the week the score counts for. */
  readonly endedAt: Date;
  readonly userId: string;
  readonly score: number;
}
export interface RatingEntry {
  readonly userId: string;
  readonly mode: string;
  readonly ordinal: number;
}

export interface LeaderboardSource {
  /** The scores of matches that ended at or after `since`; only of these matches, or of this user, if given. */
  scores(filter: { since: Date; matchIds?: readonly string[]; userId?: string }): Promise<WeeklyScore[]>;
  /** The current ratings of these users, or of everyone. */
  ratings(userIds?: readonly string[]): Promise<RatingEntry[]>;
}

/**
 * Runs `update` while nobody else, on any process, writes the leaderboards. So what it
 * reads is still true when it writes it to Redis, also during a rebuild (R85-09-00).
 */
export async function withLeaderboardLock<T>(db: Database, update: (source: LeaderboardSource) => Promise<T>): Promise<T> {
  return transaction(
    db,
    async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${LEADERBOARD_LOCK})`);
      const isAccount = eq(user.isAnonymous, false);
      return update({
        scores: async ({ since, matchIds, userId }) =>
          matchIds?.length === 0
            ? []
            : tx
                .select({ matchId: matches.id, mode: matches.mode, endedAt: matches.endedAt, userId: user.id, score: matchPlayers.score })
                .from(matchPlayers)
                .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
                .innerJoin(user, eq(user.id, matchPlayers.userId))
                .where(and(isAccount, gte(matches.endedAt, since), matchIds && inArray(matches.id, [...matchIds]), userId === undefined ? undefined : eq(user.id, userId))),
        ratings: async (userIds) =>
          userIds?.length === 0
            ? []
            : tx
                .select({ userId: playerRatings.userId, mode: playerRatings.mode, ordinal: playerRatings.ordinal })
                .from(playerRatings)
                .innerJoin(user, eq(user.id, playerRatings.userId))
                .where(and(isAccount, userIds && inArray(user.id, [...userIds]))),
      });
    },
    LOCK_IDLE_MS,
  );
}
