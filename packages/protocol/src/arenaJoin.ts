/**
 * Joining the arena (SRS §8.3, S1-T10, S1-T13).
 *
 * A client joins with
 *   client.joinOrCreate(ARENA_ROOM, arenaJoinOptions(CORE_MODE))
 * (arenaJoinOptions and protocolMismatchMessage live in index.ts, next to
 * PROTOCOL_VERSION.)
 * Rooms are grouped by `mode` (filterBy(["mode"])). The server checks
 * `protocolVersion` before any room is created or joined; a client built
 * against another version gets PROTOCOL_MISMATCH_CODE and should ask the
 * player to refresh the page.
 */
import { z } from "zod";

/** Name the game server registers the arena room under. */
export const ARENA_ROOM = "arena";

/**
 * The single Core mode (SRS §3: one map, one mode; sprint plan A-06). The
 * `mode` option exists so more modes can be added without a protocol change.
 */
export const CORE_MODE = "ffa";

/** A mode identifier: lowercase letters, digits and dashes, starting with a letter. */
export const gameModeSchema = z.string().regex(/^[a-z][a-z0-9-]{0,23}$/);
export type GameMode = z.infer<typeof gameModeSchema>;

export const arenaJoinOptionsSchema = z.strictObject({
  protocolVersion: z.number().int(),
  mode: gameModeSchema,
});
export type ArenaJoinOptions = z.infer<typeof arenaJoinOptionsSchema>;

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
