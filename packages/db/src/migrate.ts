/**
 * `pnpm db:migrate` placeholder (S0-T04). Drizzle migrations arrive in Sprint 5;
 * until then this only proves the database is reachable.
 */
import { createPool, ping } from "./index.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("[db:migrate] DATABASE_URL is required but not set. See .env.example.");
  process.exit(1);
}

const pool = createPool(url);
try {
  await ping(pool);
  console.log("[db:migrate] Database reachable. No migrations yet (schema arrives in Sprint 5).");
} catch (err) {
  console.error(`[db:migrate] Could not reach the database: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
