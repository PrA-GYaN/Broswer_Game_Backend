/**
 * Builds the Colyseus server. Kept separate from index.ts so tests can boot it.
 *
 * RedisPresence and RedisDriver are used from day one, even with a single
 * process (PLT-08, SRS §11): adding processes is then a config change.
 */
import { createServer, type Server as HttpServer } from "node:http";
import { Server, matchMaker, type BeforeUpgradeHandler } from "@colyseus/core";
import { RedisDriver } from "@colyseus/redis-driver";
import { RedisPresence } from "@colyseus/redis-presence";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { ARENA_3D_ROOM, ARENA_ROOM, MAX_MESSAGE_BYTES, PRIVATE_ARENA_3D_ROOM, PRIVATE_ARENA_ROOM, PROTOCOL_VERSION } from "@pragyan0000/arena-protocol";
import { regionFrom, type GameServerEnv } from "@arena/config/env";
import { activeBan, createDatabase, createPool } from "@arena/db";
import * as Sentry from "@sentry/node";
import { Redis } from "ioredis";
import { setAccess } from "./access/access.js";
import { registerApi } from "./access/api.js";
import { createAuth } from "./access/auth.js";
import { createGameTokens } from "./access/gameToken.js";
import { HttpGate, RateLimiter } from "./access/httpGate.js";
import { RoomCodes } from "./access/roomCodes.js";
import { serveKicks } from "./admin/kickChannel.js";
import { PROCESS_MACHINE_KEY, createFlyReplayHandler } from "./fly-routing.js";
import { rootLogger } from "./logger.js";
import { startMaintenance } from "./maintenance.js";
import { ResultRecorder } from "./results/recorder.js";
import { setResultSink } from "./results/sink.js";
import { Arena3dRoom } from "./rooms/Arena3dRoom.js";
import { ArenaMatchRoom, DEFAULT_ROOM_SETTINGS, type ArenaRoomSettings } from "./rooms/ArenaMatchRoom.js";
import { prepareMaps } from "./rooms/maps3d.js";
import { PrivateArena3dRoom } from "./rooms/PrivateArena3dRoom.js";
import { PrivateArenaRoom } from "./rooms/PrivateArenaRoom.js";
import { releaseFrom } from "./sentry.js";
import { LiveStats, processStats } from "./stats/liveStats.js";
import { tickTimes3d } from "./stats/tickTimes.js";

export interface GameServerHandle {
  server: Server;
  presence: RedisPresence;
  state: { draining: boolean };
}

/**
 * Registers the rooms. Public arena matchmaking (S1-T13, SRS §8.3): clients
 * call joinOrCreate("arena", { mode, protocolVersion }); filterBy(["mode"])
 * puts clients with the same mode in the same room and keeps modes apart.
 * Options given here override the client's, so a client can't set them.
 *
 * Private rooms (S5-T18) are made with create("arena-private", { mode, bots,
 * protocolVersion }) and joined by id, which GET /api/rooms/:code gives out.
 *
 * The 3D mode, `fps`, has the same two kinds of room under names of its own (S8-T08).
 */
export function defineRooms(server: Server, settings: ArenaRoomSettings = DEFAULT_ROOM_SETTINGS): void {
  server.define(ARENA_ROOM, ArenaMatchRoom, settings).filterBy(["mode"]);
  server.define(PRIVATE_ARENA_ROOM, PrivateArenaRoom, settings);
  server.define(ARENA_3D_ROOM, Arena3dRoom, settings).filterBy(["mode"]);
  server.define(PRIVATE_ARENA_3D_ROOM, PrivateArena3dRoom, settings);
}

/**
 * The WebSocket transport, with the message size limit (S2-T08). Tests build
 * their servers with it too, so they run under the production limit. The rate
 * limit is applied by the rooms (ArenaRoom.guard).
 */
export function createTransport(beforeUpgrade?: BeforeUpgradeHandler, server: HttpServer = createServer()): WebSocketTransport {
  return new WebSocketTransport({ server, maxPayload: MAX_MESSAGE_BYTES, ...(beforeUpgrade ? { beforeUpgrade } : {}) });
}

export function createGameServer(env: GameServerEnv): GameServerHandle {
  const presence = new RedisPresence(env.REDIS_URL);
  const driver = new RedisDriver(env.REDIS_URL);
  const state = { draining: false };

  // Fails at once when Redis is down, instead of queueing commands: whoever asks then refuses access (R40-07).
  const redis = new Redis(env.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1, commandTimeout: 2_000, connectTimeout: 5_000 });
  redis.on("error", (error) => rootLogger().warn({ err: error, component: "redis" }, "Redis connection problem"));
  const pool = createPool(env.DATABASE_URL, { onError: (error) => rootLogger().warn({ err: error, component: "postgres" }, "Postgres connection problem") });
  const db = createDatabase(pool);

  const tokens = createGameTokens(env);
  const roomCodes = new RoomCodes(redis);
  const limiter = new RateLimiter(redis, env);
  const banOf = (userId: string) => activeBan(db, userId);
  setAccess({ tokens, activeBan: banOf, roomCodes });
  const recorder = new ResultRecorder(db, redis, rootLogger());
  setResultSink((result) => recorder.record(result));
  const auth = createAuth(env, db, rootLogger(), (accountId, matchIds) => recorder.guestUpgraded(accountId, matchIds));
  const stats = new LiveStats(redis, () => matchMaker.processId);

  const httpServer = createServer();
  new HttpGate(limiter, env).protect(httpServer);
  let kicks: Awaited<ReturnType<typeof serveKicks>> | undefined;
  let maintenance: ReturnType<typeof startMaintenance> | undefined;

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
    transport: createTransport(beforeUpgrade, httpServer),
    express: (app) => {
      // Fly health check. Returns 503 while draining so the proxy stops sending
      // new connections (ADR-010, Q2).
      app.get("/healthz", async (_req, res) => {
        const redisAnswers = await redis
          .ping()
          .then(() => true)
          .catch(() => false);
        res.status(state.draining ? 503 : 200).json({
          status: state.draining ? "draining" : "ok",
          redis: redisAnswers,
          processId: matchMaker.processId,
          machineId: env.FLY_MACHINE_ID ?? null,
          region: regionFrom(env),
          protocolVersion: PROTOCOL_VERSION,
          release: releaseFrom(env) ?? null,
        });
      });
      registerApi(app, { auth, tokens, activeBan: banOf, limiter, roomCodes, read: { db, redis, stats } });
      // Only this process. /api/stats has the total. Once a 3D match has been played, also how long its ticks take.
      app.get("/stats", (_req, res) => {
        res.setHeader("cache-control", "no-store");
        const fps = tickTimes3d.summary();
        res.json({ ...processStats(), ...(fps.ticks > 0 && { fps }) });
      });
      app.get("/", (_req, res) => {
        res.type("text/plain").send("Project Arena game server");
      });
      // Report errors thrown by the routes above (OBS-02).
      Sentry.setupExpressErrorHandler(app);
    },
    beforeListen: async () => {
      // Record processId -> machine so any machine can fly-replay to this one.
      await presence.hset(PROCESS_MACHINE_KEY, matchMaker.processId, env.FLY_MACHINE_ID ?? "local");
      kicks = await serveKicks(redis);
      stats.start();
      maintenance = startMaintenance(db, redis, rootLogger());
      prepareMaps(); // now, and not in the first tick of a match
    },
  });

  defineRooms(server, { interpDelayMs: env.INTERP_DELAY, region: regionFrom(env), serverVersion: releaseFrom(env) ?? null, botDifficulty: env.BOT_DIFFICULTY });

  server.onShutdown(async () => {
    state.draining = true;
    await presence.hdel(PROCESS_MACHINE_KEY, matchMaker.processId).catch(() => undefined);
    await kicks?.stop();
    maintenance?.stop();
    await stats.stop();
    recorder.stop();
    redis.disconnect();
    await pool.end().catch(() => undefined);
    // Send any queued Sentry events before the process exits.
    await Sentry.flush(2000);
  });

  return { server, presence, state };
}
