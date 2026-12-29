/** What becomes of guests: an account (AUTH-07), or nothing (AUTH-09). */
import { and, asc, eq, inArray, lt, notExists, sql } from "drizzle-orm";
import { bans, adminAuditLog, guestLinks, matchPlayers, playerRatings, session, user } from "./schema.js";
import type { Database } from "./index.js";
import { transaction } from "./transaction.js";

/** The name in admin_audit_log for what the server does by itself. */
export const SYSTEM_ACTOR = "system";

/**
 * Moves everything a guest has to the account they signed in to: all of it, or
 * nothing. Returns the ids of the matches that moved. Doing it again moves whatever
 * the guest has had since.
 *
 * - For a mode in which the account has a rating, that rating stays.
 * - If both played in the same match, the account keeps its own result. The guest's
 *   stays in the match, but belongs to nobody.
 * - Bans move too, so a banned guest can't get rid of one by signing in.
 */
export async function upgradeGuest(db: Database, guestId: string, accountId: string): Promise<string[]> {
  return transaction(db, async (tx) => {
    // Waits for a match of either that is being recorded, and keeps the next one waiting.
    const users = await tx.select({ id: user.id, isAnonymous: user.isAnonymous }).from(user).where(inArray(user.id, [guestId, accountId])).orderBy(asc(user.id)).for("update");
    if (users.find((u) => u.id === guestId)?.isAnonymous !== true) throw new Error("The guest to upgrade doesn't exist, or is not a guest.");
    if (users.find((u) => u.id === accountId)?.isAnonymous !== false) throw new Error("The account to upgrade to doesn't exist, or is a guest.");

    const matchesOfAccount = tx.select({ id: matchPlayers.matchId }).from(matchPlayers).where(eq(matchPlayers.userId, accountId));
    await tx
      .update(matchPlayers)
      .set({ userId: null })
      .where(and(eq(matchPlayers.userId, guestId), inArray(matchPlayers.matchId, matchesOfAccount)));
    const moved = await tx.update(matchPlayers).set({ userId: accountId }).where(eq(matchPlayers.userId, guestId)).returning({ matchId: matchPlayers.matchId });

    const ratings = await tx.delete(playerRatings).where(eq(playerRatings.userId, guestId)).returning();
    if (ratings.length > 0) await tx.insert(playerRatings).values(ratings.map((r) => ({ ...r, userId: accountId }))).onConflictDoNothing();

    const carried = await tx.update(bans).set({ userId: accountId }).where(eq(bans.userId, guestId)).returning();
    if (carried.length > 0) {
      await tx.insert(adminAuditLog).values(
        carried.map((ban) => ({ actor: SYSTEM_ACTOR, action: "ban" as const, target: accountId, details: { reason: ban.reason, expiresAt: ban.expiresAt?.toISOString() ?? null, carriedOverFromGuest: guestId } })),
      );
    }

    await tx.insert(guestLinks).values({ guestId, userId: accountId }).onConflictDoUpdate({ target: guestLinks.guestId, set: { userId: accountId } });
    return moved.map((m) => m.matchId);
  });
}

export const GUEST_LIFETIME_DAYS = 30;

export interface CleanupResult {
  readonly deleted: number;
  /** Guests that could not be deleted. They are tried again next time. */
  readonly failed: ReadonlyArray<{ readonly userId: string; readonly error: Error }>;
}

/**
 * Deletes guests older than 30 days who have never finished a match. Stays away from
 * guests with a ban, which must outlive them, and from guests who have been here in the
 * last days: their session is still valid, or ended less than a day ago, so they may be
 * playing right now (R85-05-00).
 */
export async function deleteUnusedGuests(db: Database): Promise<CleanupResult> {
  const has = (table: typeof matchPlayers | typeof bans | typeof session, more = sql`true`) =>
    notExists(db.select({ one: sql`1` }).from(table).where(and(eq(table.userId, user.id), more)));
  const unused = and(
    eq(user.isAnonymous, true),
    lt(user.createdAt, sql`now() - make_interval(days => ${GUEST_LIFETIME_DAYS})`),
    has(matchPlayers),
    has(bans),
    has(session, sql`${session.expiresAt} > now() - interval '1 day'`),
  );
  let deleted = 0;
  const failed: Array<CleanupResult["failed"][number]> = [];
  for (let after = ""; ; ) {
    const page = await db.select({ id: user.id }).from(user).where(and(unused, sql`${user.id} > ${after}`)).orderBy(asc(user.id)).limit(500);
    if (page.length === 0) return { deleted, failed };
    after = page.at(-1)!.id;
    for (const { id } of page) {
      try {
        // Checks everything again: the guest may have come back since. If a result arrives
        // at this very moment, the foreign key refuses the deletion.
        deleted += (await db.delete(user).where(and(eq(user.id, id), unused)).returning({ id: user.id })).length;
      } catch (error) {
        failed.push({ userId: id, error: error as Error });
      }
    }
  }
}
