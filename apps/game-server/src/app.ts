/**
 * Builds the Colyseus server. Kept separate from index.ts so tests can boot it.
 *
 * RedisPresence and RedisDriver are used from day one, even with a single
 * process (PLT-08, SRS §11): adding processes is then a config change.
 */
import { Server, matchMaker } from "@colyseus/core";
import { RedisDriver } from "@colyseus/redis-driver";
import { RedisPresence } from "@colyseus/redis-presence";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ARENA_ROOM, HELLO_ROOM, PROTOCOL_VERSION } from "@pragyan0000/arena-protocol";
import type { GameServerEnv } from "@arena/config/env";
import * as Sentry from "@sentry/node";
import { PROCESS_MACHINE_KEY, createFlyReplayHandler } from "./fly-routing.js";
import { rootLogger } from "./logger.js";
import { ArenaMatchRoom } from "./rooms/ArenaMatchRoom.js";
import { HelloRoom } from "./rooms/HelloRoom.js";
import { releaseFrom } from "./sentry.js";
import { registerSpikeRoutes } from "./spike.js";

export interface GameServerHandle {
  server: Server;
  presence: RedisPresence;
  state: { draining: boolean };
}

/**
 * Registers the rooms. Public arena matchmaking (S1-T13, SRS §8.3): clients
 * call joinOrCreate("arena", { mode, protocolVersion }); filterBy(["mode"])
 * puts clients with the same mode in the same room and keeps modes apart.
 */
export function defineRooms(server: Server): void {
  server.define(HELLO_ROOM, HelloRoom);
  server.define(ARENA_ROOM, ArenaMatchRoom).filterBy(["mode"]);
}

export function createGameServer(env: GameServerEnv): GameServerHandle {
  const presence = new RedisPresence(env.REDIS_URL);
  const driver = new RedisDriver(env.REDIS_URL);
  const state = { draining: false };

  const beforeUpgrade = createFlyReplayHandler(
    env.FLY_MACHINE_ID,
    {
      machineFor: async (processId) => {
        const id = await presence.hget(PROCESS_MACHINE_KEY, processId);
        return id ?? undefined;
      },
    },
    (msg) => rootLogger().info({ component: "fly-routing" }, msg),
  );

  const server = new Server({
    presence,
    driver,
    publicAddress: env.GAME_SERVER_PUBLIC_ADDRESS,
    greet: false,
    transport: new WebSocketTransport({ ...(beforeUpgrade ? { beforeUpgrade } : {}) }),
    express: (app) => {
      // Fly health check. Returns 503 while draining so the proxy stops sending
      // new connections (ADR-010, Q2).
      app.get("/healthz", async (_req, res) => {
        const redis = await presence
          .hget(PROCESS_MACHINE_KEY, matchMaker.processId)
          .then(() => true)
          .catch(() => false);
        res.status(state.draining ? 503 : 200).json({
          status: state.draining ? "draining" : "ok",
          redis,
          processId: matchMaker.processId,
          machineId: env.FLY_MACHINE_ID ?? null,
          region: env.FLY_REGION ?? null,
          protocolVersion: PROTOCOL_VERSION,
          release: releaseFrom(env) ?? null,
        });
      });
      // Spike Q1/Q2 evidence: which machine answered this request.
      app.get("/spike/whoami", (_req, res) => {
        res.setHeader("cache-control", "no-store");
        res.json({
          processId: matchMaker.processId,
          machineId: env.FLY_MACHINE_ID ?? null,
          region: env.FLY_REGION ?? null,
          draining: state.draining,
          startedAt: startedAt,
        });
      });
      registerSpikeRoutes(app);
      app.get("/", (_req, res) => {
        res.type("text/plain").send("Project Arena game server");
      });
      // Report errors thrown by the routes above (OBS-02).
      Sentry.setupExpressErrorHandler(app);
    },
    beforeListen: async () => {
      // Record processId -> machine so any machine can fly-replay to this one.
      await presence.hset(PROCESS_MACHINE_KEY, matchMaker.processId, env.FLY_MACHINE_ID ?? "local");
    },
  });

  defineRooms(server);

  server.onShutdown(async () => {
    state.draining = true;
    await presence.hdel(PROCESS_MACHINE_KEY, matchMaker.processId).catch(() => undefined);
    // Send any queued Sentry events before the process exits.
    await Sentry.flush(2000);
  });

  return { server, presence, state };
}

const startedAt = new Date().toISOString();
