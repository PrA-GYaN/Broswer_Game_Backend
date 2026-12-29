/** How the API answers. Shapes: arena-protocol's api.ts. */
import { ServerError } from "@colyseus/core";
import type { ApiErrorCode } from "@pragyan0000/arena-protocol";
import type { Request, Response } from "express";
import { rootLogger } from "../logger.js";
import { refuse, unavailable } from "./httpGate.js";

export function send(res: Response, body: object): void {
  res.setHeader("cache-control", "no-store");
  res.json(body);
}

export function fail(res: Response, status: number, error: ApiErrorCode, message: string): void {
  refuse(res, { status, error, message });
}

const ERROR_OF_STATUS: Record<number, ApiErrorCode> = { 401: "unauthorized", 403: "banned" };

/** Runs a handler. A check that can't be made refuses the request: no database, no access. */
export function answer(handler: (req: Request, res: Response) => Promise<void>) {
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
