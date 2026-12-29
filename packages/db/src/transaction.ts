import { sql } from "drizzle-orm";
import type { Database } from "./index.js";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** What a query needs, inside a transaction or outside. */
export type Queries = Pick<Database, "select">;

/** Below QUERY_TIMEOUT_MS, so that Postgres gives up before the pool does. */
const STATEMENT_TIMEOUT_MS = 4_000;

/**
 * A transaction that Postgres itself ends when something hangs. The pool's own limit
 * only stops waiting: the connection would go back to the pool with the transaction,
 * and its locks, still open. `idleMs` is how long the caller may take between queries.
 */
export function transaction<T>(db: Database, run: (tx: Transaction) => Promise<T>, idleMs = 10_000): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('statement_timeout', ${String(STATEMENT_TIMEOUT_MS)}, true), set_config('idle_in_transaction_session_timeout', ${String(idleMs)}, true)`);
    return run(tx);
  });
}
