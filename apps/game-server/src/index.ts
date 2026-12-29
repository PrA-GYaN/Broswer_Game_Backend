/** Game server entry point (PLT-06, R55-02). Listens on PORT (default 2567). */
import { gameServerStartupSchema, loadEnvOrExit, regionFrom, resolveDrainBudget } from "@arena/config/env";
import { countPendingMigrations } from "@arena/db";
import { createScrub } from "./access/scrub.js";
import { createGameServer } from "./app.js";
import { createLogger, setRootLogger } from "./logger.js";
import { releaseFrom } from "./sentry.js";

const env = loadEnvOrExit(gameServerStartupSchema, "game-server");

// Structured JSON logs (OBS-01), tagged with the same release as Sentry events.
const log = createLogger({ level: env.LOG_LEVEL, release: releaseFrom(env), scrub: createScrub(process.env) });
setRootLogger(log);

const drain = resolveDrainBudget(env.KILL_TIMEOUT_S);
// The drain budget only matters where deploys stop the process (Fly / production).
if (drain.warning && (env.FLY_MACHINE_ID || env.NODE_ENV === "production")) log.warn({ drainBudgetS: drain.seconds }, drain.warning);

// Render doesn't always wait for CI, which migrates the database: a push that changes
// render.yaml deploys at once. Stopping here fails that deploy, so the running version
// stays (R30-28-00). A database that doesn't answer is no reason to stop: the server
// then refuses joins, and /healthz still works (R40-06-00).
const pending = await countPendingMigrations(env.DATABASE_URL).catch((error: unknown) => {
  log.warn({ err: error }, "could not check the database migrations");
  return 0;
});
if (pending > 0) {
  log.fatal({ pending }, "the database lacks migrations of this version: run pnpm db:migrate");
  process.exit(1);
}

const { server } = createGameServer(env);

await server.listen(env.PORT, "0.0.0.0");
log.info(
  {
    port: env.PORT,
    presence: "redis",
    driver: "redis",
    machineId: env.FLY_MACHINE_ID ?? "local",
    region: regionFrom(env),
    drainBudgetS: drain.seconds,
    interpDelayMs: env.INTERP_DELAY,
    signIn: ["guest", ...(env.GOOGLE_CLIENT_ID ? ["google"] : []), ...(env.GITHUB_CLIENT_ID ? ["github"] : [])],
    botDifficulty: env.BOT_DIFFICULTY,
    fpsBotMatch: env.FPS_BOT_MATCH,
    gameTokenKid: env.GAME_TOKEN_KID,
    sentry: env.SENTRY_DSN ? "on" : "off",
  },
  "game server listening",
);
