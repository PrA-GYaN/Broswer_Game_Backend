/**
 * Chores of the database: usernames for accounts that have none, and once a day the
 * deletion of guests who never played (AUTH-09, Q-16).
 *
 * The server may sleep or restart at any time, so nothing counts on a timer of a day:
 * Redis remembers for 24 h that the cleanup has run, and every process asks at its start
 * and every 15 minutes. If Redis forgets, the cleanup runs once more, which does no harm.
 */
import { assignMissingUsernames, deleteUnusedGuests, type Database } from "@arena/db";
import type { Redis } from "ioredis";
import type { Logger } from "./logger.js";

const CLEANUP_DONE = "maintenance:guest-cleanup";
const CLEANUP_EVERY_S = 24 * 3600;
const CHECK_INTERVAL_MS = 15 * 60_000;
const RETRY_INTERVAL_MS = 60_000;

export async function runMaintenance(db: Database, redis: Redis, log: Logger): Promise<void> {
  const named = await assignMissingUsernames(db);
  if (named > 0) log.info({ accounts: named }, "usernames assigned");

  if (!(await redis.set(CLEANUP_DONE, new Date().toISOString(), "EX", CLEANUP_EVERY_S, "NX"))) return;
  try {
    const { deleted, failed } = await deleteUnusedGuests(db);
    for (const { userId, error } of failed) log.warn({ err: error, userId }, "a guest could not be deleted");
    log.info({ deleted, failed: failed.length }, "guest cleanup done");
  } catch (error) {
    await redis.del(CLEANUP_DONE).catch(() => undefined); // it is still due
    throw error;
  }
}

export function startMaintenance(db: Database, redis: Redis, rootLog: Logger): { stop: () => void } {
  const log = rootLog.child({ component: "maintenance" });
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  const check = async () => {
    const next = await runMaintenance(db, redis, log).then(
      () => CHECK_INTERVAL_MS,
      (err: unknown) => {
        log.warn({ err }, "maintenance failed: trying again in a minute");
        return RETRY_INTERVAL_MS;
      },
    );
    if (!stopped) timer = setTimeout(() => void check(), next).unref();
  };
  // Not at once: the connection to Redis is still being made.
  timer = setTimeout(() => void check(), 5_000).unref();
  return {
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
