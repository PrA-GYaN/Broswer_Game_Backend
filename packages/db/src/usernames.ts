/** The unique names of accounts (Q-05). Guests have none. */
import { randomInt } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { Database } from "./index.js";
import { user } from "./schema.js";

/**
 * A username for a new account: "Nova Prime" may become "nova-prime-482913". That it is
 * free is very likely, not certain: the unique constraint has the last word.
 */
export function newUsername(displayName: string): string {
  const slug = displayName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${slug || "player"}-${randomInt(100_000, 1_000_000)}`;
}

/** Gives a username to every account that has none: those from before Sprint 6 (R85-14-00). Returns how many. */
export async function assignMissingUsernames(db: Database): Promise<number> {
  const missing = and(eq(user.isAnonymous, false), isNull(user.username));
  const accounts = await db.select({ id: user.id, name: user.name }).from(user).where(missing);
  let assigned = 0;
  for (const { id, name } of accounts) {
    assigned += (await db.update(user).set({ username: newUsername(name) }).where(and(eq(user.id, id), missing)).returning({ id: user.id })).length;
  }
  return assigned;
}
