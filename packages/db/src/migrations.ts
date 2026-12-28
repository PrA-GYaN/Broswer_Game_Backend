import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

/** Any number, the same for everyone who migrates this database. */
const MIGRATION_LOCK = 7_205_001;
const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

/**
 * Applies the migrations that this database doesn't have yet, all in one
 * transaction: a migration that fails changes nothing. Runs started at the same
 * time wait for each other. Returns how many migrations were applied.
 *
 * The lock belongs to the connection, so DATABASE_URL must be a direct
 * connection or Supabase's session pooler (port 5432), not the transaction pooler.
 */
export async function runMigrations(databaseUrl: string): Promise<number> {
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 15_000 });
  await client.connect();
  try {
    await client.query("SET lock_timeout = '60s'");
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK]);
    const before = await countApplied(client);
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS });
    return (await countApplied(client)) - before;
  } finally {
    await client.end(); // also releases the lock
  }
}

async function countApplied(client: pg.Client): Promise<number> {
  const table = await client.query<{ name: string | null }>("SELECT to_regclass('drizzle.__drizzle_migrations') AS name");
  if (!table.rows[0]?.name) return 0;
  const count = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
  return count.rows[0]!.n;
}
