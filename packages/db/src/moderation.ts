/** Bans and the admin audit log (AUTH-11, AUTH-12, S5-T16). */
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import type { Database } from "./index.js";
import { adminAuditLog, bans, user } from "./schema.js";
import type { Queries } from "./transaction.js";

export interface Ban {
  readonly reason: string;
  /** Null: for good. */
  readonly expiresAt: Date | null;
}

const isActive = () => or(isNull(bans.expiresAt), gt(bans.expiresAt, sql`now()`));

/** The ban that keeps this user out right now, if there is one. */
export async function activeBan(db: Queries, userId: string): Promise<Ban | undefined> {
  const [ban] = await db
    .select({ reason: bans.reason, expiresAt: bans.expiresAt })
    .from(bans)
    .where(and(eq(bans.userId, userId), isActive()))
    .orderBy(sql`${bans.expiresAt} DESC NULLS FIRST`)
    .limit(1);
  return ban;
}

export interface FoundUser {
  readonly id: string;
  readonly name: string;
  readonly isAnonymous: boolean;
  readonly createdAt: Date;
}

/** The user with this id, or else everyone with this display name (names are not unique). Newest first, at most 10. */
export async function findUsers(db: Database, idOrName: string): Promise<FoundUser[]> {
  const fields = { id: user.id, name: user.name, isAnonymous: user.isAnonymous, createdAt: user.createdAt };
  const byId = await db.select(fields).from(user).where(eq(user.id, idOrName));
  if (byId.length > 0) return byId;
  return db
    .select(fields)
    .from(user)
    .where(sql`lower(${user.name}) = lower(${idOrName})`)
    .orderBy(desc(user.createdAt))
    .limit(10);
}

interface AdminAction {
  readonly userId: string;
  readonly reason: string;
  /** The operator's name, for the audit log. */
  readonly operator: string;
}

/** Holds the user's row, so that two operators can't change the same user's bans at once. */
async function lockUser(tx: Queries, userId: string): Promise<boolean> {
  return (await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update")).length > 0;
}

/** Bans a user and logs it, both or neither. */
export async function banUser(db: Database, { userId, reason, operator, expiresAt = null }: AdminAction & { expiresAt?: Date | null }): Promise<"banned" | "already_banned" | "unknown_user"> {
  return db.transaction(async (tx) => {
    if (!(await lockUser(tx, userId))) return "unknown_user";
    if (await activeBan(tx, userId)) return "already_banned";
    await tx.insert(bans).values({ userId, reason, createdBy: operator, expiresAt });
    await tx.insert(adminAuditLog).values({ actor: operator, action: "ban", target: userId, details: { reason, expiresAt: expiresAt?.toISOString() ?? null } });
    return "banned";
  });
}

/** Lifts every active ban of a user and logs it, both or neither. */
export async function unbanUser(db: Database, { userId, reason, operator }: AdminAction): Promise<"unbanned" | "not_banned" | "unknown_user"> {
  return db.transaction(async (tx) => {
    if (!(await lockUser(tx, userId))) return "unknown_user";
    const lifted = await tx
      .update(bans)
      .set({ expiresAt: sql`now()` })
      .where(and(eq(bans.userId, userId), isActive()))
      .returning({ id: bans.id });
    if (lifted.length === 0) return "not_banned";
    await tx.insert(adminAuditLog).values({ actor: operator, action: "unban", target: userId, details: { reason } });
    return "unbanned";
  });
}

/** Logs a kick before it is carried out, so there is never a kick without an entry. Returns the entry's id. */
export async function recordKick(db: Database, { userId, ...by }: AdminAction): Promise<number> {
  return recordRequest(db, "kick", userId, by);
}

/** The same for a rebuild of the leaderboards. */
export async function recordRebuild(db: Database, by: Omit<AdminAction, "userId">): Promise<number> {
  return recordRequest(db, "lb:rebuild", "leaderboards", by);
}

async function recordRequest(db: Database, action: "kick" | "lb:rebuild", target: string, { reason, operator }: Omit<AdminAction, "userId">): Promise<number> {
  const [entry] = await db
    .insert(adminAuditLog)
    .values({ actor: operator, action, target, details: { reason, outcome: "requested" } })
    .returning({ id: adminAuditLog.id });
  return entry!.id;
}

/** Adds to the log entry of a kick or a rebuild what became of it. */
export async function recordOutcome(db: Database, entryId: number, outcome: Record<string, unknown>): Promise<void> {
  await db
    .update(adminAuditLog)
    .set({ details: sql`${adminAuditLog.details} || ${JSON.stringify(outcome)}::jsonb` })
    .where(eq(adminAuditLog.id, entryId));
}
export { recordOutcome as recordKickOutcome };
