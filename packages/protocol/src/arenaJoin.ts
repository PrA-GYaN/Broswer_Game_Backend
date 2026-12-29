/**
 * Joining the arena (SRS §8.3, S1-T10, S1-T13).
 *
 * A client joins with
 *   client.auth.token = gameToken;   // from POST /api/game-token
 *   client.joinOrCreate(ARENA_ROOM, arenaJoinOptions(CORE_MODE, weapon))
 * (arenaJoinOptions and protocolMismatchMessage live in index.ts, next to
 * PROTOCOL_VERSION.) Private rooms: see roomCode.ts.
 * Rooms are grouped by `mode` (filterBy(["mode"])). The server checks
 * `protocolVersion` before any room is created or joined; a client built
 * against another version gets PROTOCOL_MISMATCH_CODE and should ask the
 * player to refresh the page.
 */
import { z } from "zod";
import { roomCodeSchema } from "./roomCode.js";
import { weaponSchema } from "./weapon.js";

/** Name the game server registers the arena room under. */
export const ARENA_ROOM = "arena";

/** Name of the same room when it is private: hosted with `create`, joined with `joinById`, never matched. */
export const PRIVATE_ARENA_ROOM = "arena-private";

/** Classic (SRS §3; sprint plan A-06). What players get by default is DEFAULT_MODE, in arena3d.ts. */
export const CORE_MODE = "ffa";

/** A mode identifier: lowercase letters, digits and dashes, starting with a letter. */
export const gameModeSchema = z.string().regex(/^[a-z][a-z0-9-]{0,23}$/);
export type GameMode = z.infer<typeof gameModeSchema>;

/**
 * The modes that ARENA_ROOM and PRIVATE_ARENA_ROOM play. They only run Classic, so
 * anything else is refused, also `fps`, which has rooms of its own (arena3d.ts). Modes that start with
 * `e2e-` are Classic too: tests use them to keep to rooms of their own.
 */
export const classicModeSchema = gameModeSchema.regex(new RegExp(`^(?:${CORE_MODE}|e2e-.+)$`), "This game mode does not exist.");

/** What the player fights with until the match ends. DEFAULT_WEAPON if it is left out; an unknown one is refused. */
const weapon = weaponSchema.optional();

export const arenaJoinOptionsSchema = z.strictObject({
  protocolVersion: z.number().int(),
  mode: classicModeSchema,
  weapon,
});
export type ArenaJoinOptions = z.infer<typeof arenaJoinOptionsSchema>;

/** What the host of a private room sends. */
export const privateHostOptionsSchema = z.strictObject({
  protocolVersion: z.number().int(),
  mode: classicModeSchema,
  /** Whether bots fill the room. */
  bots: z.boolean(),
  weapon,
});
export type PrivateHostOptions = z.infer<typeof privateHostOptionsSchema>;

/** What everyone else sends to get into a private room. */
export const privateJoinOptionsSchema = z.strictObject({
  protocolVersion: z.number().int(),
  code: roomCodeSchema,
  weapon,
});
export type PrivateJoinOptions = z.infer<typeof privateJoinOptionsSchema>;

/**
 * Error code a client receives when its PROTOCOL_VERSION differs from the
 * server's (HTTP 426 Upgrade Required). The client should ask for a refresh.
 */
export const PROTOCOL_MISMATCH_CODE = 426;

/**
 * Error code for a client that got a seat before the match started but connected
 * after it (HTTP 409 Conflict). Joining again finds another room.
 */
export const MATCH_STARTED_CODE = 409;

/** This player is in the room already, for example in another tab (HTTP 423 Locked). */
export const ALREADY_IN_ROOM_CODE = 423;

/** The game token is missing, expired or not valid (HTTP 401). Get a new one and join again. */
export const GAME_TOKEN_REJECTED_CODE = 401;
/** The player is banned (HTTP 403). */
export const BANNED_CODE = 403;
/** The room code is not this room's, or its 2 hours are over (HTTP 404). */
export const ROOM_CODE_REJECTED_CODE = 404;
/** The server can't check the player right now, so nobody gets in (HTTP 503). */
export const ACCESS_UNAVAILABLE_CODE = 503;
