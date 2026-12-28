/**
 * The game server's HTTP API (S5), apart from /api/auth/*, which is Better Auth's.
 *
 *   POST /api/game-token        session → { token, expiresAt }
 *   GET  /api/rooms/:code       game token (Authorization: Bearer) → { roomId }
 *
 * Every refusal has a JSON body with one of API_ERRORS.
 */
import { z } from "zod";

export const API_ERRORS = [
  "invalid_request",
  /** No valid session, or no valid game token. */
  "unauthorized",
  "banned",
  "origin_not_allowed",
  "rate_limited",
  /** A database the server needs doesn't answer. Try again later. */
  "unavailable",
  "not_found",
  /** Not 6 characters of the code alphabet: a typing mistake. */
  "code_invalid",
  "code_unknown",
  /** It worked once, but its 2 hours are over. */
  "code_expired",
  "room_full",
  "room_started",
  /** The match behind this code is over. */
  "room_closed",
] as const;
export type ApiErrorCode = (typeof API_ERRORS)[number];

export const apiErrorSchema = z.object({ error: z.enum(API_ERRORS), message: z.string() });
export type ApiError = z.infer<typeof apiErrorSchema>;

export const gameTokenResponseSchema = z.object({
  token: z.string(),
  /** ISO 8601. */
  expiresAt: z.iso.datetime(),
});
export type GameTokenResponse = z.infer<typeof gameTokenResponseSchema>;

export const roomLookupResponseSchema = z.object({ roomId: z.string() });
export type RoomLookupResponse = z.infer<typeof roomLookupResponseSchema>;
