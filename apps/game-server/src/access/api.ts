/** The HTTP API next to Colyseus' own routes: sessions, game tokens and private room codes. Shapes: arena-protocol's api.ts. */
import { ServerError, matchMaker } from "@colyseus/core";
import type { Ban } from "@arena/db";
import { roomCodeSchema, type ApiErrorCode, type GameTokenResponse, type RoomLookupResponse } from "@pragyan0000/arena-protocol";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import express, { type Application, type Request, type Response } from "express";
import { z } from "zod";
import { rootLogger } from "../logger.js";
import { authorisePlayer, bannedMessage } from "./access.js";
import type { Auth } from "./auth.js";
import type { GameTokens } from "./gameToken.js";
import { refuse, tooMany, unavailable, type RateLimiter } from "./httpGate.js";
import type { RoomCodes } from "./roomCodes.js";

export interface ApiServices {
  readonly auth: Auth;
  readonly tokens: Pick<GameTokens, "issue">;
  readonly activeBan: (userId: string) => Promise<Ban | undefined>;
  readonly limiter: RateLimiter;
  readonly roomCodes: Pick<RoomCodes, "find">;
}

/** What a private room says about itself when somebody looks up its code. */
export type JoinStatus = "open" | "full" | "started";

const CODE_ERRORS = {
  invalid: [400, "code_invalid", "A room code has 6 letters and digits. Check it for typing mistakes."],
  unknown: [404, "code_unknown", "There is no room with this code."],
  expired: [410, "code_expired", "This room code has expired."],
  closed: [410, "room_closed", "This room is closed."],
  full: [409, "room_full", "This room is full."],
  started: [409, "room_started", "The match in this room has already started."],
} as const satisfies Record<string, readonly [number, ApiErrorCode, string]>;

export function registerApi(app: Application, { auth, tokens, activeBan, limiter, roomCodes }: ApiServices): void {
  // Better Auth reads the request body itself, so it comes before any body parser.
  app.all("/api/auth/*path", toNodeHandler(auth));

  app.post("/api/game-token", express.json({ limit: "1kb" }), answer(async (req, res) => {
    if (!z.strictObject({}).optional().safeParse(req.body).success) return fail(res, 400, "invalid_request", "This request has no body.");
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    if (!session) return fail(res, 401, "unauthorized", "Sign in, or start a guest session, first.");
    const { id: userId, name } = session.user;
    const retryAfterS = await limiter.hit("token", userId);
    if (retryAfterS > 0) return refuse(res, tooMany(retryAfterS));
    const ban = await activeBan(userId);
    if (ban) return fail(res, 403, "banned", bannedMessage(ban));
    const { token, expiresAt } = await tokens.issue({ userId, name });
    return send(res, { token, expiresAt: expiresAt.toISOString() } satisfies GameTokenResponse);
  }));

  app.get("/api/rooms/:code", answer(async (req, res) => {
    await authorisePlayer(/^Bearer (\S+)$/i.exec(req.headers.authorization ?? "")?.[1]);
    const refuseCode = (reason: keyof typeof CODE_ERRORS) => {
      const [status, error, message] = CODE_ERRORS[reason];
      return fail(res, status, error, message);
    };
    const code = roomCodeSchema.safeParse(req.params["code"]);
    if (!code.success) return refuseCode("invalid");
    const found = await roomCodes.find(code.data);
    if (typeof found === "string") return refuseCode(found);
    const status = await joinStatusOf(found.roomId);
    return status === "open" ? send(res, { roomId: found.roomId } satisfies RoomLookupResponse) : refuseCode(status);
  }));

  // Everything else under /api, and bodies express.json could not read.
  app.use("/api", (_req, res) => fail(res, 404, "not_found", "There is nothing here."));
  app.use("/api", (error: { status?: number }, _req: Request, res: Response, next: (error: unknown) => void) =>
    error.status !== undefined && error.status < 500 ? fail(res, error.status, "invalid_request", "The request body can't be read.") : next(error),
  );
}

async function joinStatusOf(roomId: string): Promise<JoinStatus | "closed"> {
  if ((await matchMaker.query({ roomId })).length === 0) return "closed";
  // The room may be on another server process, or go away while we ask.
  return matchMaker.remoteRoomCall<never>(roomId, "joinStatus" as never).catch(() => "closed") as Promise<JoinStatus | "closed">;
}

function send(res: Response, body: object): void {
  res.setHeader("cache-control", "no-store");
  res.json(body);
}

function fail(res: Response, status: number, error: ApiErrorCode, message: string): void {
  refuse(res, { status, error, message });
}

const ERROR_OF_STATUS: Record<number, ApiErrorCode> = { 401: "unauthorized", 403: "banned" };

/** Runs a handler. A check that can't be made refuses the request: no database, no access. */
function answer(handler: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response): Promise<void> => {
    try {
      await handler(req, res);
    } catch (error) {
      const known = error instanceof ServerError ? ERROR_OF_STATUS[error.code] : undefined;
      if (known) return fail(res, (error as ServerError).code, known, (error as ServerError).message);
      rootLogger().error({ err: error, component: "api", path: req.route?.path }, "request failed: refusing it");
      refuse(res, unavailable);
    }
  };
}
