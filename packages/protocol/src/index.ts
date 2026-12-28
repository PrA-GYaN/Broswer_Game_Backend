/**
 * protocol: the contract between the game server and the browser client
 * (SRS §6, S1-T08): message types, Zod schemas, the Colyseus state schema and
 * PROTOCOL_VERSION.
 */
import { z } from "zod";
import type { ArenaJoinOptions, GameMode } from "./arenaJoin.js";
import { CORE_MODE } from "./arenaJoin.js";

/**
 * Version of the client-server message formats, and the single source of
 * truth for the version check at join (S1-T10). Bump it whenever a message,
 * the join options or the state schema changes in a way an older client
 * can't handle.
 *
 * 0: Sprint 0 hello room.
 * 1: Sprint 1 arena room (InputMsg, ArenaState, arena join options).
 * 2: Sprint 2 ping/pong; the server applies up to 2 inputs per tick, limits
 *    message size and rate, and holds a dropped player's slot.
 * 3: Sprint 3 combat: the server acts on InputMsg.actions and viewTick, and
 *    PlayerState carries HP, alive, shield, cooldowns and the current dash.
 * 4: Sprint 4 match rules: rooms go through phases, inputs only count while
 *    `playing`, and ArenaState carries the phase, match id, map, zone, pickups
 *    and scores. A room refuses new players once its match has started.
 */
export const PROTOCOL_VERSION = 4;

/** Join options for this client's protocol version. */
export function arenaJoinOptions(mode: GameMode = CORE_MODE): ArenaJoinOptions {
  return { protocolVersion: PROTOCOL_VERSION, mode };
}

/** The refresh instruction a client with another PROTOCOL_VERSION receives. */
export function protocolMismatchMessage(clientVersion: unknown): string {
  // Only a number is echoed back: the value comes from the client.
  const client = typeof clientVersion === "number" && Number.isFinite(clientVersion) ? `protocol ${clientVersion}` : "no protocol version";
  return `This game client is out of date (${client}, server ${PROTOCOL_VERSION}). Please refresh the page to load the latest version.`;
}

export {
  ARENA_ROOM,
  CORE_MODE,
  MATCH_STARTED_CODE,
  PROTOCOL_MISMATCH_CODE,
  arenaJoinOptionsSchema,
  gameModeSchema,
  type ArenaJoinOptions,
  type GameMode,
} from "./arenaJoin.js";
export { ALL_ACTIONS, Action, INPUT_MESSAGE, UINT32_MAX, inputMsgSchema, type InputMsg } from "./inputMsg.js";
export { PING_MESSAGE, PONG_MESSAGE, pingMsgSchema, pongMsgSchema, type PingMsg, type PongMsg } from "./pingMsg.js";
export { MAX_MESSAGES_PER_SECOND, MAX_MESSAGE_BYTES, RECONNECTION_WINDOW_S } from "./limits.js";
export {
  ArenaState,
  MATCH_PHASES,
  PICKUP_KINDS,
  PickupState,
  PlayerState,
  ScoreState,
  ZoneState,
  arenaStateSchema,
  pickupStateSchema,
  playerStateSchema,
  scoreStateSchema,
  zoneStateSchema,
  type ArenaStateSnapshot,
  type MatchPhase,
  type PickupKind,
  type PlayerStateSnapshot,
} from "./arenaState.js";

/** Name of the hello-world room registered by the Sprint 0 game server. */
export const HELLO_ROOM = "hello";

export const helloMessageSchema = z.strictObject({
  greeting: z.string().max(64),
});
export type HelloMessage = z.infer<typeof helloMessageSchema>;
