/** `pnpm db:migrate`: brings the database at DATABASE_URL up to date. Exits with 1 if it can't, which stops a deploy. */
import { runMigrations } from "./migrations.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("[db:migrate] DATABASE_URL is required but not set. See .env.example.");
  process.exit(1);
}

try {
  const applied = await runMigrations(url);
  console.log(applied === 0 ? "[db:migrate] The database is up to date." : `[db:migrate] Applied ${applied} migration(s).`);
} catch (error) {
  // drizzle puts the database's own message in `cause`. Neither contains the connection string.
  const { message, cause } = error as Error;
  console.error(`[db:migrate] Failed, nothing was changed: ${message}${cause instanceof Error ? `\n  ${cause.message}` : ""}`);
  process.exitCode = 1;
}
