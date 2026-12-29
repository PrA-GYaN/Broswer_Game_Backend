/** The queries behind the read APIs (API-01 to API-04). User ids stay on the server: see readApi.ts. */
import { and, asc, count, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { Database } from "./index.js";
import { matches, matchPlayers, playerRatings, user } from "./schema.js";

export interface AccountName {
  readonly userId: string;
  readonly username: string;
  readonly name: string;
}
const accountName = { userId: user.id, username: sql<string>`${user.username}`, name: user.name };

/** Only accounts have a username, so this never finds a guest. */
export async function findAccount(db: Database, username: string): Promise<AccountName | undefined> {
  return (await db.select(accountName).from(user).where(and(eq(user.isAnonymous, false), eq(user.username, username.toLowerCase()))))[0];
}

/** The names of these accounts, by user id. Any that is gone or has no username yet is missing. */
export async function accountNames(db: Database, userIds: readonly string[]): Promise<Map<string, AccountName>> {
  if (userIds.length === 0) return new Map();
  const rows = await db.select(accountName).from(user).where(and(eq(user.isAnonymous, false), sql`${user.username} IS NOT NULL`, inArray(user.id, [...userIds])));
  return new Map(rows.map((row) => [row.userId, row]));
}

/** Everything an account has done, over all modes, and its rating in each mode. */
export async function playerProfile(db: Database, userId: string) {
  const sum = (column: AnyPgColumn) => sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);
  const [stats] = await db
    .select({
      matches: count(),
      wins: sql<number>`count(*) FILTER (WHERE ${matchPlayers.placement} = 1)`.mapWith(Number),
      eliminations: sum(matchPlayers.eliminations),
      deaths: sum(matchPlayers.deaths),
      damageDealt: sum(matchPlayers.damageDealt),
      averagePlacement: sql<number | null>`avg(${matchPlayers.placement})::float8`,
    })
    .from(matchPlayers)
    .where(eq(matchPlayers.userId, userId));
  const ratings = await db
    .select({ mode: playerRatings.mode, rating: playerRatings.ordinal, matches: playerRatings.gamesPlayed })
    .from(playerRatings)
    .where(eq(playerRatings.userId, userId))
    .orderBy(asc(playerRatings.mode));
  return { stats: stats!, ratings };
}

export interface MatchSeat {
  readonly slot: number;
  readonly userId: string | null;
  /** Null for a human. */
  readonly botName: string | null;
  /** The account that played. Null for a bot, a guest, and a human who no longer has a user. */
  readonly account: { readonly username: string | null; readonly name: string } | null;
  readonly weapon: string;
  readonly placement: number;
  readonly score: number;
  readonly eliminations: number;
  readonly deaths: number;
  readonly damageDealt: number;
  readonly ratingBefore: number | null;
  readonly ratingAfter: number | null;
}
export type RecordedMatch = typeof matches.$inferSelect & { readonly seats: readonly MatchSeat[] };

/** These matches with their players, best placement first. */
async function withSeats(db: Database, found: ReadonlyArray<typeof matches.$inferSelect>): Promise<RecordedMatch[]> {
  if (found.length === 0) return [];
  const rows = await db
    .select({ seat: matchPlayers, isAnonymous: user.isAnonymous, username: user.username, name: user.name })
    .from(matchPlayers)
    .leftJoin(user, eq(user.id, matchPlayers.userId))
    .where(inArray(matchPlayers.matchId, found.map((m) => m.id)))
    .orderBy(asc(matchPlayers.placement), asc(matchPlayers.slot));
  return found.map((match) => ({
    ...match,
    seats: rows.filter((r) => r.seat.matchId === match.id).map(({ seat, isAnonymous, username, name }) => ({ ...seat, account: isAnonymous === false && name !== null ? { username, name } : null })),
  }));
}

export async function findMatch(db: Database, matchId: string): Promise<RecordedMatch | undefined> {
  return (await withSeats(db, await db.select().from(matches).where(eq(matches.id, matchId))))[0];
}

/**
 * A user's matches, newest first: match ids sort by time. With `before`, only those that
 * come after that match in this order. Undefined if `before` is not a match of theirs.
 */
export async function matchHistory(db: Database, userId: string, { limit, before }: { limit: number; before?: string | undefined }): Promise<RecordedMatch[] | undefined> {
  const theirs = eq(matchPlayers.userId, userId);
  if (before !== undefined && (await db.select({ id: matchPlayers.matchId }).from(matchPlayers).where(and(theirs, eq(matchPlayers.matchId, before)))).length === 0) return undefined;
  const page = await db
    .select({ match: matches })
    .from(matchPlayers)
    .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
    .where(and(theirs, before === undefined ? undefined : lt(matchPlayers.matchId, before)))
    .orderBy(desc(matchPlayers.matchId))
    .limit(limit);
  return withSeats(db, page.map((p) => p.match));
}
