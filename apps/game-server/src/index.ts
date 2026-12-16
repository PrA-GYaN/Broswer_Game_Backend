/** Game server entry point (PLT-06, R55-02). Listens on PORT (default 2567). */
import { gameServerEnvSchema, loadEnvOrExit, resolveDrainBudget } from "@arena/config/env";
import { createGameServer } from "./app.js";
import { releaseFrom } from "./sentry.js";

const env = loadEnvOrExit(gameServerEnvSchema, "game-server");

const drain = resolveDrainBudget(env.KILL_TIMEOUT_S);
// The drain budget only matters where deploys stop the process (Fly / production).
if (drain.warning && (env.FLY_MACHINE_ID || env.NODE_ENV === "production")) console.warn(`[game-server] WARNING: ${drain.warning}`);

const { server } = createGameServer(env);

await server.listen(env.PORT, "0.0.0.0");
console.log(
  `[game-server] listening on :${env.PORT} with RedisPresence + RedisDriver` +
    ` (machine=${env.FLY_MACHINE_ID ?? "local"}, region=${env.FLY_REGION ?? "local"}, drain budget=${drain.seconds}s,` +
    ` sentry=${env.SENTRY_DSN ? "on" : "off"}, release=${releaseFrom(env) ?? "unknown"})`,
);
