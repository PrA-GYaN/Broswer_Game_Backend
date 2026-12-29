/**
 * Records finished matches (RES-01 to RES-06, ADR-007): first Postgres, in one
 * transaction, then the leaderboards in Redis. Each step can be repeated, so whatever
 * fails is tried again for up to 10 minutes, also when the match got into Postgres and
 * only the leaderboards are missing.
 */
import { recordMatch, type Database, type MatchResult } from "@arena/db";
import * as Sentry from "@sentry/node";
import type { Redis } from "ioredis";
import type { Logger } from "../logger.js";
import { countResultWriteFailure } from "./failures.js";
import { updateLeaderboards } from "./leaderboards.js";
import { ratingSystem } from "./ratings.js";
import { RetryQueue } from "./RetryQueue.js";

export class ResultRecorder {
  readonly #queue = new RetryQueue();
  readonly #log: Logger;

  constructor(
    private readonly db: Database,
    private readonly redis: Redis,
    log: Logger,
  ) {
    this.#log = log.child({ component: "results" });
  }

  /** Returns at once, and never throws: a match must not suffer from its predecessor's result. */
  record(result: MatchResult): void {
    const log = this.#log.child({ matchId: result.id });
    let written = false;
    this.#queue.add({
      run: async () => {
        if (!written) {
          const isNew = await recordMatch(this.db, result, ratingSystem);
          written = true;
          log.info({ isNew, players: result.players.length }, "match recorded");
        }
        await updateLeaderboards(this.db, this.redis, [result.id]);
      },
      failed: (err, nextTryInMs) => log.warn({ err, written, nextTryInMs }, "recording a match failed: trying again"),
      giveUp: (error) => (written ? this.#leaderboardsBehind(log, error, { matchId: result.id }) : this.#lost(log, error, result)),
    });
  }

  /** A guest became an account, which now has these matches: they and its ratings go on the leaderboards. */
  guestUpgraded(accountId: string, matchIds: readonly string[]): void {
    const log = this.#log.child({ userId: accountId });
    this.#queue.add({
      run: () => updateLeaderboards(this.db, this.redis, matchIds, accountId),
      failed: (err, nextTryInMs) => log.warn({ err, nextTryInMs }, "putting a new account on the leaderboards failed: trying again"),
      giveUp: (error) => this.#leaderboardsBehind(log, error, { userId: accountId }),
    });
  }

  /** What is not recorded yet is lost, until shutting down waits for it (a later sprint). */
  stop(): void {
    if (this.#queue.size > 0) this.#log.error({ pending: this.#queue.size }, "stopping with results that are not recorded");
    this.#queue.stop();
  }

  /** The result goes to Sentry as text: Sentry cuts off nested objects. */
  #lost(log: Logger, error: unknown, result: MatchResult): void {
    countResultWriteFailure();
    log.error({ err: error, result }, "a match could not be recorded: giving up");
    Sentry.withScope((scope) => {
      scope.setTags({ component: "results", matchId: result.id });
      scope.setExtra("result", JSON.stringify(result));
      Sentry.captureException(new Error("A match result could not be recorded", { cause: error }));
    });
  }

  /** Nothing is lost: Postgres has it all. */
  #leaderboardsBehind(log: Logger, error: unknown, tags: Record<string, string>): void {
    log.error({ err: error }, "the leaderboards could not be updated: run pnpm admin lb:rebuild");
    Sentry.withScope((scope) => {
      scope.setTags({ component: "results", ...tags });
      Sentry.captureException(new Error("The leaderboards are behind: run lb:rebuild", { cause: error }));
    });
  }
}
