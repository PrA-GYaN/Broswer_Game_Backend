/** Recording finished matches, with the ratings they change (RES-01, RES-02, SRS §9.2, ADR-007). */
import { asc, inArray, and, eq, sql } from "drizzle-orm";
import type { Database } from "./index.js";
import { guestLinks, matches, matchPlayers, playerRatings, user } from "./schema.js";
import { transaction, type Transaction } from "./transaction.js";

export interface ResultPlayer {
  /** Null for a bot. */
  readonly userId: string | null;
  /** Null for a human. */
  readonly botName: string | null;
  readonly weapon: string;
  readonly placement: number;
  readonly score: number;
  readonly eliminations: number;
  readonly deaths: number;
  readonly damageDealt: number;
}

/** Everything that is recorded about a match. */
export interface MatchResult {
  readonly id: string;
  readonly region: string;
  readonly mode: string;
  readonly map: string;
  readonly seed: number;
  readonly startedAt: Date;
  readonly endedAt: Date;
  readonly durationMs: number;
  readonly endReason: string;
  readonly serverVersion: string | null;
  /** Best placement first: the order they are stored in. */
  readonly players: readonly ResultPlayer[];
}

export interface Skill {
  readonly mu: number;
  readonly sigma: number;
}
export interface Rating extends Skill {
  /** One number to rank players by. */
  readonly ordinal: number;
}
/** The rating maths, which the game server brings along. */
export interface RatingSystem {
  /** What a player has before their first rated match. */
  readonly initial: Rating;
  /** New ratings, in the order given. A lower placement is better, and equal ones are a draw. */
  rate(players: ReadonlyArray<{ readonly skill: Skill; readonly placement: number }>): Rating[];
}

/** Humans a match needs to change ratings. */
export const MIN_RATED_HUMANS = 2;

/**
 * Records a match, its players and its rating changes: all of it, or nothing. False
 * if the match was already there, and then nothing changes, so a write whose outcome
 * is unknown can simply be repeated.
 */
export async function recordMatch(db: Database, { players, ...match }: MatchResult, ratings: RatingSystem): Promise<boolean> {
  const humans = players.filter((p) => p.botName === null);
  return transaction(db, async (tx) => {
    const inserted = await tx
      .insert(matches)
      .values({ ...match, humanCount: humans.length, botCount: players.length - humans.length })
      .onConflictDoNothing()
      .returning({ id: matches.id });
    if (inserted.length === 0) return false;

    const userOf = await currentUsers(tx, humans.map((p) => p.userId!));
    const seats = players.map((player, slot) => ({ ...player, matchId: match.id, slot, userId: player.userId === null ? null : userOf.get(player.userId)! }));
    const changes = humans.length >= MIN_RATED_HUMANS ? await updateRatings(tx, match.mode, seats.filter((s) => s.botName === null), ratings) : new Map<string, RatingChange>();
    await tx.insert(matchPlayers).values(
      seats.map((seat) => {
        const change = seat.userId === null ? undefined : changes.get(seat.userId);
        return { ...seat, ratingBefore: change?.before ?? null, ratingAfter: change?.after ?? null };
      }),
    );
    return true;
  });
}

/**
 * Whose results these are now, by the user id they played under. A guest may have
 * become an account since (R85-03-00). Null: the user is gone, or the same person
 * already has a place in this match with their account (R85-02-00). They still count
 * as a human, but the result belongs to nobody.
 *
 * The locks keep a guest from being upgraded or deleted until the match is recorded.
 */
async function currentUsers(tx: Transaction, playedAs: readonly string[]): Promise<Map<string, string | null>> {
  const existing = async (ids: string[]) =>
    ids.length === 0 ? [] : (await tx.select({ id: user.id }).from(user).where(inArray(user.id, ids)).orderBy(asc(user.id)).for("key share")).map((u) => u.id);
  const present = new Set(await existing([...playedAs]));
  // Asked after the locks: an upgrade that was under way has finished by now.
  const links = new Map((await tx.select().from(guestLinks).where(inArray(guestLinks.guestId, [...playedAs]))).map((l) => [l.guestId, l.userId]));
  for (const id of await existing([...new Set(links.values())])) present.add(id);

  const result = new Map<string, string | null>();
  const taken = new Set(playedAs.filter((id) => !links.has(id)));
  for (const id of playedAs) {
    const now = links.get(id) ?? id;
    const theirs = present.has(now) && (now === id || !taken.has(now));
    if (theirs) taken.add(now);
    result.set(id, theirs ? now : null);
  }
  return result;
}

interface RatingChange {
  readonly before: number;
  readonly after: number;
}

/** Rates the humans of a match against each other. Someone without a user is an opponent with the initial rating. */
async function updateRatings(tx: Transaction, mode: string, humans: ReadonlyArray<{ userId: string | null; placement: number }>, system: RatingSystem): Promise<Map<string, RatingChange>> {
  const ids = humans.flatMap((h) => h.userId ?? []).sort();
  if (ids.length === 0) return new Map();
  // First give everyone a row, because only a row can be locked. Always in the same order,
  // so that two matches with the same players wait for each other instead of deadlocking.
  await tx
    .insert(playerRatings)
    .values(ids.map((userId) => ({ userId, mode, ...system.initial })))
    .onConflictDoNothing();
  const rows = await tx
    .select()
    .from(playerRatings)
    .where(and(eq(playerRatings.mode, mode), inArray(playerRatings.userId, ids)))
    .orderBy(asc(playerRatings.userId))
    .for("update");
  const before = new Map(rows.map((row) => [row.userId, row]));
  const after = system.rate(humans.map(({ userId, placement }) => ({ skill: (userId === null ? undefined : before.get(userId)) ?? system.initial, placement })));

  const updates = humans.flatMap(({ userId }, i) => (userId === null ? [] : [{ userId, mode, ...after[i]!, gamesPlayed: before.get(userId)!.gamesPlayed + 1 }]));
  await tx
    .insert(playerRatings)
    .values(updates)
    .onConflictDoUpdate({
      target: [playerRatings.userId, playerRatings.mode],
      set: { mu: sql`excluded.mu`, sigma: sql`excluded.sigma`, ordinal: sql`excluded.ordinal`, gamesPlayed: sql`excluded.games_played`, updatedAt: sql`now()` },
    });
  return new Map(updates.map(({ userId, ordinal }) => [userId, { before: before.get(userId)!.ordinal, after: ordinal }]));
}
