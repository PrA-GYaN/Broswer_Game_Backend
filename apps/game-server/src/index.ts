/** Game server entry point (PLT-06, R55-02). Listens on PORT (default 2567). */
import { gameServerEnvSchema, loadEnvOrExit, regionFrom, resolveDrainBudget } from "@arena/config/env";
import { createGameServer } from "./app.js";
import { createLogger, setRootLogger } from "./logger.js";
import { releaseFrom } from "./sentry.js";

const env = loadEnvOrExit(gameServerEnvSchema, "game-server");

// Structured JSON logs (OBS-01), tagged with the same release as Sentry events.
const log = createLogger({ level: env.LOG_LEVEL, release: releaseFrom(env) });
setRootLogger(log);

const drain = resolveDrainBudget(env.KILL_TIMEOUT_S);
// The drain budget only matters where deploys stop the process (Fly / production).
if (drain.warning && (env.FLY_MACHINE_ID || env.NODE_ENV === "production")) log.warn({ drainBudgetS: drain.seconds }, drain.warning);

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
    sentry: env.SENTRY_DSN ? "on" : "off",
  },
  "game server listening",
);
