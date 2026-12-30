/**
 * The game server's HTTP API (S5), apart from /api/auth/*, which is Better Auth's.
 *
 *   POST /api/game-token        session → { token, expiresAt }
 *   GET  /api/rooms/:code       game token (Authorization: Bearer) → { roomId, mode }
 *
 * Open to everyone (S6). A parameter that isn't valid, or isn't known, is refused.
 *
 *   GET  /api/leaderboard?mode=&period=&page=&limit=    → LeaderboardResponse
 *   GET  /api/users/:username                           → ProfileResponse
 *   GET  /api/users/:username/matches?cursor=&limit=    → MatchHistoryResponse
 *   GET  /api/matches/:id                               → MatchDetail
 *   GET  /api/stats                                     → StatsResponse, for all servers
 *   GET  /stats                                         → StatsResponse, for one server process
 *
 * Every refusal has a JSON body with one of API_ERRORS.
 */
import { z } from "zod";
import { fpsModeSchema } from "./arena3d.js";
import { CORE_MODE, classicModeSchema, gameModeSchema } from "./arenaJoin.js";
import { matchDetailSchema } from "./matchSummary.js";

export const API_ERRORS = [
  "invalid_request",
  /** No valid session, or no valid game token. */
  "unauthorized",
  "banned",
  "origin_not_allowed",
  "rate_limited",
  /** A database the server needs doesn't answer. Try again later. */
  "unavailable",
  /** Also an unknown username or match id. */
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

/** `mode` says what the room plays, so that the right game and weapons can be shown before joining. */
export const roomLookupResponseSchema = z.object({ roomId: z.string(), mode: gameModeSchema });
export type RoomLookupResponse = z.infer<typeof roomLookupResponseSchema>;

// --- Read APIs (S6) -------------------------------------------------------------

export const PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
/** Numbers in a query string: digits only. */
const queryNumber = (max: number) =>
  z
    .string()
    .regex(/^[1-9]\d{0,8}$/, "must be a whole number above 0")
    .transform(Number)
    .pipe(z.number().max(max));
const limitSchema = queryNumber(MAX_PAGE_SIZE).default(PAGE_SIZE);

/** `global`: by rating, of all time. `weekly`: by the match scores of this week (Monday to Sunday, UTC). */
export const LEADERBOARD_PERIODS = ["global", "weekly"] as const;
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number];

export const leaderboardQuerySchema = z.strictObject({
  /** Only a mode that exists. Classic if it is left out. */
  mode: z.union([classicModeSchema, fpsModeSchema]).default(CORE_MODE),
  period: z.enum(LEADERBOARD_PERIODS).default("global"),
  /** From 1. A page past the end is empty. */
  page: queryNumber(1_000_000).default(1),
  limit: limitSchema,
});

export const leaderboardResponseSchema = z.object({
  mode: z.string(),
  period: z.enum(LEADERBOARD_PERIODS),
  page: z.number().int(),
  limit: z.number().int(),
  /** Players on this leaderboard, over all pages. */
  total: z.number().int(),
  entries: z.array(
    z.object({
      rank: z.number().int().min(1),
      username: z.string(),
      name: z.string(),
      /** The rating (not a whole number, and it can be negative), or the sum of this week's match scores. */
      score: z.number(),
    }),
  ),
});
export type LeaderboardResponse = z.infer<typeof leaderboardResponseSchema>;

/** Names an account in an address. Any case is accepted; the server always answers in lower case. */
export const usernameSchema = z
  .string()
  .max(40)
  .toLowerCase()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

export const profileResponseSchema = z.object({
  username: z.string(),
  name: z.string(),
  /** One for each mode with a rated match, that is one with at least 2 humans. */
  ratings: z.array(z.object({ mode: z.string(), rating: z.number(), matches: z.number().int() })),
  /** Over all modes. */
  stats: z.object({
    matches: z.number().int(),
    /** Matches with placement 1, also when it was shared. */
    wins: z.number().int(),
    eliminations: z.number().int(),
    deaths: z.number().int(),
    damageDealt: z.number().int(),
    /** Null before the first match. */
    averagePlacement: z.number().nullable(),
  }),
});
export type ProfileResponse = z.infer<typeof profileResponseSchema>;

export const matchHistoryQuerySchema = z.strictObject({
  /** `nextCursor` of the page before: the id of its last match. */
  cursor: z.uuidv7().optional(),
  limit: limitSchema,
});

export const matchHistoryResponseSchema = z.object({
  /** Newest first. `you` is the `id` of the participant whose history this is. */
  matches: z.array(matchDetailSchema.extend({ you: z.string() })),
  /** Null on the last page. */
  nextCursor: z.uuidv7().nullable(),
});
export type MatchHistoryResponse = z.infer<typeof matchHistoryResponseSchema>;

export const matchIdSchema = z.uuidv7();

export const statsResponseSchema = z.object({
  /** Humans with a connection to a room. */
  humans: z.number().int(),
  bots: z.number().int(),
  rooms: z.number().int(),
});
export type StatsResponse = z.infer<typeof statsResponseSchema>;
