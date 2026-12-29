/** `pnpm admin ban|unban|kick|lb:rebuild`. Needs DATABASE_URL and REDIS_URL, for production from .env.production. */
import { adminEnvSchema, loadEnvOrExit } from "@arena/config/env";
import { createDatabase, createPool } from "@arena/db";
import { Redis } from "ioredis";
import { createScrub } from "../src/access/scrub.js";
import { runAdminCommand } from "../src/admin/commands.js";

const env = loadEnvOrExit(adminEnvSchema, "admin");
const scrub = createScrub(process.env);
const pool = createPool(env.DATABASE_URL);
const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2, connectTimeout: 5_000 });
redis.on("error", () => undefined); // reported by the command that needed it

try {
  const { ok, message } = await runAdminCommand(process.argv.slice(2), createDatabase(pool), redis);
  (ok ? console.log : console.error)(message);
  process.exitCode = ok ? 0 : 1;
} catch (error) {
  const { message, cause } = error as Error;
  console.error(scrub(`The database could not be used: ${cause instanceof Error ? cause.message : message}. Check whether anything was changed before trying again.`));
  process.exitCode = 1;
} finally {
  redis.disconnect();
  await pool.end();
}
