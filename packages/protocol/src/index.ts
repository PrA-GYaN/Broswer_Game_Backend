/**
 * protocol: the contract between the game server and the browser client
 * (SRS §6, S1-T08): message types, Zod schemas, the Colyseus state schema and
 * PROTOCOL_VERSION.
 */
import type { ArenaJoinOptions, GameMode, PrivateHostOptions, PrivateJoinOptions } from "./arenaJoin.js";
import { CORE_MODE } from "./arenaJoin.js";
import type { Map3dId } from "./arena3d.js";
import type { Weapon } from "./weapon.js";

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
 * 5: Sprint 5 bots and access: every join needs a game token, private rooms
 *    have a room name and options of their own, ArenaState carries names, bot
 *    labels, deaths, damage, the room code and the bot setting, and the server
 *    sends a match summary. A lone player's match starts, with bots.
 * 6: Sprint 7 guns: a weapon in every kind of join options, the RELOAD action,
 *    bullet start and end messages, the weapon, ammo, reload and recoil in
 *    PlayerState, and the weapon in match summaries and stored matches.
 * 7: Sprint 8 3D mode: rooms, input and state of its own (arena3d.ts), and the
 *    mode in the answer to a room code. Classic's messages are unchanged.
 * 8: Sprint 10 instant shots in 3D: shot messages in place of bullet start and end,
 *    viewTick, USE and SCOPE in the 3D input, doors, unrest and scope in the 3D state,
 *    and the map in a private 3D room's options. Classic's messages are unchanged.
 */
export const PROTOCOL_VERSION = 8;

/** Join options for this client's protocol version. Without a weapon the player gets DEFAULT_WEAPON. */
export function arenaJoinOptions(mode: GameMode = CORE_MODE, weapon?: Weapon): ArenaJoinOptions {
  return { protocolVersion: PROTOCOL_VERSION, mode, ...(weapon && { weapon }) };
}

/**
 * Options for `client.create(PRIVATE_ARENA_ROOM, ...)`. The room's code then appears in `state.roomCode`.
 * Only the 3D mode has a choice of maps; without one the server picks.
 */
export function privateHostOptions(bots: boolean, mode: GameMode = CORE_MODE, weapon?: Weapon, map?: Map3dId): PrivateHostOptions & { map?: Map3dId } {
  return { protocolVersion: PROTOCOL_VERSION, mode, bots, ...(weapon && { weapon }), ...(map && { map }) };
}

/** Options for `client.joinById(roomId, ...)`, with the room id from GET /api/rooms/:code. */
export function privateJoinOptions(code: string, weapon?: Weapon): PrivateJoinOptions {
  return { protocolVersion: PROTOCOL_VERSION, code, ...(weapon && { weapon }) };
}

/** The refresh instruction a client with another PROTOCOL_VERSION receives. */
export function protocolMismatchMessage(clientVersion: unknown): string {
  // Only a number is echoed back: the value comes from the client.
  const client = typeof clientVersion === "number" && Number.isFinite(clientVersion) ? `protocol ${clientVersion}` : "no protocol version";
  return `This game client is out of date (${client}, server ${PROTOCOL_VERSION}). Please refresh the page to load the latest version.`;
}

export {
  ACCESS_UNAVAILABLE_CODE,
  ALREADY_IN_ROOM_CODE,
  ARENA_ROOM,
  BANNED_CODE,
  CORE_MODE,
  GAME_TOKEN_REJECTED_CODE,
  MATCH_STARTED_CODE,
  PRIVATE_ARENA_ROOM,
  PROTOCOL_MISMATCH_CODE,
  ROOM_CODE_REJECTED_CODE,
  arenaJoinOptionsSchema,
  classicModeSchema,
  gameModeSchema,
  privateHostOptionsSchema,
  privateJoinOptionsSchema,
  type ArenaJoinOptions,
  type GameMode,
  type PrivateHostOptions,
  type PrivateJoinOptions,
} from "./arenaJoin.js";
export { ALL_ACTIONS, Action, INPUT_MESSAGE, UINT32_MAX, inputMsgSchema, type InputMsg } from "./inputMsg.js";
export {
  BULLET_END_MESSAGE,
  BULLET_START_MESSAGE,
  DEFAULT_WEAPON,
  WEAPONS,
  bulletEndMsgSchema,
  bulletEndSchema,
  bulletStartMsgSchema,
  bulletStartSchema,
  weaponSchema,
  type BulletEnd,
  type BulletStart,
  type Weapon,
} from "./weapon.js";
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
export { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, ROOM_CODE_TTL_S, roomCodeSchema, roomSharePath } from "./roomCode.js";
export { DISPLAY_NAME_MAX, DISPLAY_NAME_MIN, displayNameSchema, normalizeDisplayName } from "./displayName.js";
export { BOT_LABEL, GUEST_NAME, MATCH_SUMMARY_MESSAGE, botDisplayName, matchDetailSchema, matchSummarySchema, type MatchDetail, type MatchSummary, type ParticipantSummary } from "./matchSummary.js";
export {
  API_ERRORS,
  LEADERBOARD_PERIODS,
  MAX_PAGE_SIZE,
  PAGE_SIZE,
  apiErrorSchema,
  gameTokenResponseSchema,
  leaderboardQuerySchema,
  leaderboardResponseSchema,
  matchHistoryQuerySchema,
  matchHistoryResponseSchema,
  matchIdSchema,
  profileResponseSchema,
  roomLookupResponseSchema,
  statsResponseSchema,
  usernameSchema,
  type ApiError,
  type ApiErrorCode,
  type GameTokenResponse,
  type LeaderboardPeriod,
  type LeaderboardResponse,
  type MatchHistoryResponse,
  type ProfileResponse,
  type RoomLookupResponse,
  type StatsResponse,
} from "./api.js";
export {
  ALL_ACTIONS_3D,
  ARENA_3D_ROOM,
  Action3d,
  Arena3dState,
  DEFAULT_GUN,
  DEFAULT_MODE,
  Door3dState,
  FPS_MODE,
  MAP_3D_IDS,
  MAX_AIM_PITCH,
  PRIVATE_ARENA_3D_ROOM,
  Pickup3dState,
  Player3dState,
  SHOTS_MESSAGE,
  Zone3dState,
  arena3dJoinOptionsSchema,
  arena3dStateSchema,
  fpsModeSchema,
  gunSchema,
  input3dMsgSchema,
  map3dIdSchema,
  modeOfRoom,
  player3dStateSchema,
  private3dHostOptionsSchema,
  private3dJoinOptionsSchema,
  roomsOf,
  shot3dSchema,
  shots3dMsgSchema,
  type Arena3dStateSnapshot,
  type Gun,
  type Input3dMsg,
  type Map3dId,
  type Player3dStateSnapshot,
  type Shot3dMsg,
} from "./arena3d.js";
