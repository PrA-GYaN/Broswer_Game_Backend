/**
 * The first check of every HTTP request and WebSocket upgrade (SRS §15, S5-T19):
 * the origin, a limit on how often, and a limit on how much. It sits in front of
 * Colyseus' matchmaking routes, which never reach Express, as well as the API.
 *
 * /healthz is exempt: Render and the keep-alive cron must always reach it.
 */
import { STATUS_CODES, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import type { GameServerEnv } from "@arena/config/env";
import { matchMaker } from "@colyseus/core";
import type { ApiErrorCode } from "@pragyan0000/arena-protocol";
import type { Redis } from "ioredis";
import { rootLogger } from "../logger.js";

export const MAX_BODY_BYTES = 16 * 1024;
const EXEMPT_PATHS = new Set(["/healthz", "/__healthcheck"]);
const WINDOW_S = 60;

export type GateEnv = Pick<GameServerEnv, "ALLOWED_ORIGINS" | "CLIENT_IP_HEADER" | "RATE_LIMIT_API_PER_MIN" | "RATE_LIMIT_SIGN_IN_PER_MIN" | "RATE_LIMIT_JOIN_PER_MIN" | "RATE_LIMIT_TOKEN_PER_MIN">;
export type RateScope = "api" | "sign-in" | "join" | "token";

/** Counts requests in Redis, so that all server processes share the limits. */
export class RateLimiter {
  readonly #limits: Record<RateScope, number>;

  constructor(
    private readonly redis: Pick<Redis, "multi">,
    env: GateEnv,
    private readonly now: () => number = Date.now,
  ) {
    this.#limits = { api: env.RATE_LIMIT_API_PER_MIN, "sign-in": env.RATE_LIMIT_SIGN_IN_PER_MIN, join: env.RATE_LIMIT_JOIN_PER_MIN, token: env.RATE_LIMIT_TOKEN_PER_MIN };
  }

  /** Seconds to wait before trying again, or 0 if this request may go ahead. Rejects when Redis doesn't answer. */
  async hit(scope: RateScope, who: string): Promise<number> {
    const seconds = this.now() / 1000;
    const window = Math.floor(seconds / WINDOW_S);
    const key = `ratelimit:${scope}:${who}:${window}`;
    const results = await this.redis.multi().incr(key).expire(key, WINDOW_S).exec();
    const [error, count] = results?.[0] ?? [new Error("no reply")];
    if (error) throw error;
    return (count as number) <= this.#limits[scope] ? 0 : Math.max(1, Math.ceil((window + 1) * WINDOW_S - seconds));
  }
}

/** Joining is limited more tightly. Coming back after a lost connection is not joining: the SDK retries quickly. */
function scopeOf(path: string): RateScope {
  if (path.startsWith("/api/auth/sign-in/")) return "sign-in";
  if (path.startsWith("/api/rooms/") || (path.startsWith("/matchmake/") && !path.startsWith("/matchmake/reconnect/"))) return "join";
  return "api";
}

export interface Refusal {
  readonly status: number;
  readonly error: ApiErrorCode;
  readonly message: string;
  readonly retryAfterS?: number;
}
export const unavailable: Refusal = { status: 503, error: "unavailable", message: "The server can't check this request right now. Try again in a moment." };
export const tooMany = (retryAfterS: number): Refusal => ({ status: 429, error: "rate_limited", message: `Too many requests. Try again in ${retryAfterS} s.`, retryAfterS });

export class HttpGate {
  readonly #origins: ReadonlySet<string>;
  #warnedAboutHeader = false;

  constructor(
    private readonly limiter: RateLimiter,
    private readonly env: GateEnv,
  ) {
    this.#origins = new Set(env.ALLOWED_ORIGINS);
  }

  /**
   * Why a request is refused, or undefined if it may go ahead. A request without an
   * Origin header doesn't come from another website's script, so it only has the
   * rate limits.
   */
  async check(path: string, header: (name: string) => string | undefined, address: string | undefined, method = "GET"): Promise<Refusal | undefined> {
    if (EXEMPT_PATHS.has(path)) return undefined;
    const origin = header("origin");
    if (origin !== undefined && !this.#origins.has(origin)) return { status: 403, error: "origin_not_allowed", message: "This website may not use this server." };
    if (method === "OPTIONS") return undefined; // the browser's question before the real request
    try {
      const retryAfterS = await this.limiter.hit(scopeOf(path), this.#clientOf(header, address));
      return retryAfterS > 0 ? tooMany(retryAfterS) : undefined;
    } catch (error) {
      rootLogger().error({ err: error, component: "http-gate" }, "rate limit check failed: refusing the request");
      return unavailable;
    }
  }

  #clientOf(header: (name: string) => string | undefined, address: string | undefined): string {
    const name = this.env.CLIENT_IP_HEADER;
    if (name) {
      const value = header(name)?.trim() ?? "";
      if (isIP(value)) return value;
      if (!this.#warnedAboutHeader) rootLogger().warn({ header: name }, "CLIENT_IP_HEADER is missing from a request: limiting it by the address of the connection");
      this.#warnedAboutHeader = true;
    }
    return address ?? "unknown";
  }

  /** Puts the gate in front of everything that listens for requests and upgrades on `server`, now or later. */
  protect(server: HttpServer): void {
    const pass = server.emit.bind(server) as (event: string, ...args: unknown[]) => boolean;
    server.emit = ((event: string, ...args: unknown[]) => {
      if (event !== "request" && event !== "upgrade") return pass(event, ...args);
      const req = args[0] as IncomingMessage;
      const path = (req.url ?? "/").split("?")[0]!;
      const header = (name: string) => [req.headers[name]].flat()[0];
      const checked = this.check(path, header, req.socket.remoteAddress, req.method);

      if (event === "request") {
        const res = args[1] as ServerResponse;
        limitBody(req);
        void checked.then((refusal) => {
          if (!refusal) return pass(event, ...args);
          // The browser only shows the website the answer if its origin is allowed.
          const origin = header("origin");
          if (origin !== undefined && this.#origins.has(origin)) for (const [key, value] of Object.entries(corsHeaders(origin))) res.setHeader(key, value);
          return refuse(res, refusal);
        });
      } else {
        const socket = args[1] as Duplex;
        const lost = () => void socket.destroy();
        socket.on("error", lost);
        void checked.then((refusal) => {
          if (socket.destroyed) return;
          if (refusal) return refuseUpgrade(socket, refusal);
          socket.off("error", lost);
          pass(event, ...args);
        });
      }
      return true;
    }) as typeof server.emit;

    // Colyseus writes the CORS headers of every response, and by default allows every origin. Refused ones never get there.
    matchMaker.controller.getCorsHeaders = (headers: Headers) => corsHeaders(headers.get("origin") ?? this.env.ALLOWED_ORIGINS[0]!);
  }
}

const corsHeaders = (origin: string) => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Expose-Headers": "set-auth-token, retry-after",
  "Access-Control-Max-Age": "600",
  Vary: "Origin",
});

export function refuse(res: ServerResponse, { status, error, message, retryAfterS }: Refusal): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  if (retryAfterS !== undefined) res.setHeader("retry-after", String(retryAfterS));
  res.end(JSON.stringify({ error, message }));
}

function refuseUpgrade(socket: Duplex, { status, error, message }: Refusal): void {
  const body = JSON.stringify({ error, message });
  const head = [`HTTP/1.1 ${status} ${STATUS_CODES[status]}`, "Content-Type: application/json", `Content-Length: ${Buffer.byteLength(body)}`, "Connection: close"];
  socket.end(`${head.join("\r\n")}\r\n\r\n${body}`);
}

/** Breaks the connection of a client that sends more than MAX_BODY_BYTES. The body parsers behind have no such limit. */
function limitBody(req: IncomingMessage): void {
  let received = 0;
  const push = req.push.bind(req);
  req.push = (chunk: Buffer | null, encoding?: BufferEncoding) => {
    received += chunk?.length ?? 0;
    if (received <= MAX_BODY_BYTES) return push(chunk, encoding);
    req.destroy();
    return false;
  };
}
