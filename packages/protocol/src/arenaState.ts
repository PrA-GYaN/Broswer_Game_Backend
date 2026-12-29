/**
 * Arena state (S1-T08, S1-T11): what the game server synchronises to clients.
 *
 * ArenaState is the Colyseus schema the room sends as binary deltas at 20 Hz.
 * arenaStateSchema is the same shape as a strict Zod schema, for checking a
 * decoded snapshot (`room.state.toJSON()`).
 *
 * Positions are float64 so clients receive the simulation's exact numbers;
 * prediction and reconciliation (S2) compare them bit for bit.
 *
 * The combat fields (S3) have the names and meaning of game-core's PlayerState,
 * so a client can rebuild that state and predict its own dash, shield, fire rate,
 * ammo and reload from it. They only go from the server to clients.
 *
 * The match fields (S4) are the phase of the room, the safe zone, the pickups and
 * the scores. Clients show them and never decide them.
 */
import { schema, t, type SchemaType } from "@colyseus/schema";
import { z } from "zod";
import { UINT32_MAX } from "./inputMsg.js";
import { roomCodeSchema } from "./roomCode.js";
import { DEFAULT_WEAPON, weaponSchema, type Weapon } from "./weapon.js";

export const PlayerState = schema(
  {
    /** Display name. A bot's starts with BOT_LABEL, which no human's can contain. */
    name: t.string().default(""),
    bot: t.boolean().default(false),
    /** Centre of the player's circle, in world units. */
    x: t.float64().default(0),
    y: t.float64().default(0),
    /** Velocity in world units per tick. */
    vx: t.float64().default(0),
    vy: t.float64().default(0),
    /** Aim angle in radians, in [-π, π]. */
    aim: t.float64().default(0),
    /** seq of the last InputMsg the server applied for this player (for reconciliation). */
    lastProcessedSeq: t.uint32().default(0),
    /** Health. The player is dead at 0. */
    hp: t.uint16().default(0),
    alive: t.boolean().default(false),
    /** The shield is up while serverTick < shieldUntil. */
    shieldUntil: t.uint32().default(0),
    /** First serverTick at which the next shot, dash and shield are accepted. */
    fireReadyAt: t.uint32().default(0),
    dashReadyAt: t.uint32().default(0),
    shieldReadyAt: t.uint32().default(0),
    /** Inputs left in the current dash (0: not dashing), and its direction as a unit vector. */
    dashTicksLeft: t.uint8().default(0),
    dashX: t.float64().default(0),
    dashY: t.float64().default(0),
    /** Picked before the match, and the same until it ends. */
    weapon: t.string<Weapon>().default(DEFAULT_WEAPON),
    /** Shots left in the magazine. 0 for the laser, which needs none. */
    ammo: t.uint8().default(0),
    /** The serverTick from which the magazine is full again. 0 when not reloading. */
    reloadUntil: t.uint32().default(0),
    /** What recoil added to the spread of the last shot, in radians. */
    recoil: t.float64().default(0),
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

/** The safe zone: a circle. All 0 until the match starts. */
export const ZoneState = schema(
  {
    x: t.float64().default(0),
    y: t.float64().default(0),
    /** A living player whose centre is further than this from (x, y) loses HP every tick. */
    radius: t.float64().default(0),
    /** The radius after the next shrink, and the serverTick it happens at. Both 0 when no shrink is left. */
    nextRadius: t.float64().default(0),
    shrinksAt: t.uint32().default(0),
  },
  "ZoneState",
);
export type ZoneState = SchemaType<typeof ZoneState>;

/** Something to pick up by touching it. `health` restores HP, `cooldown_reset` makes every ability ready. */
export const PICKUP_KINDS = ["health", "cooldown_reset"] as const;
export type PickupKind = (typeof PICKUP_KINDS)[number];

export const PickupState = schema(
  {
    kind: t.string<PickupKind>().default("health"),
    /** Centre, in world units. */
    x: t.float64().default(0),
    y: t.float64().default(0),
  },
  "PickupState",
);
export type PickupState = SchemaType<typeof PickupState>;

/** One participant's score, and their result once the match has ended. */
export const ScoreState = schema(
  {
    /** As in PlayerState, and kept here after the participant has left. */
    name: t.string().default(""),
    bot: t.boolean().default(false),
    eliminations: t.uint16().default(0),
    /** So far while playing, final once the phase is `ended`. */
    score: t.uint32().default(0),
    /** 1 is the best, and equal players share a placement. 0 until the match has ended. */
    placement: t.uint8().default(0),
    /** 1 once they are out of the match, whether they were eliminated or left. */
    deaths: t.uint8().default(0),
    /** HP they have taken from others. What a shield blocked doesn't count. */
    damageDealt: t.uint32().default(0),
  },
  "ScoreState",
);
export type ScoreState = SchemaType<typeof ScoreState>;

/**
 * The life of a room (SRS §8.1), in this order. The one step back is from
 * `countdown` to `waiting`, when too few players are left. Clients never see
 * `filling`, in which bots are added and which passes within one tick, or
 * `disposed`, which passes as they are disconnected.
 *
 * Players can only move and act while `playing`. In every other phase inputs are
 * acknowledged (lastProcessedSeq) but do nothing, so don't predict them.
 */
export const MATCH_PHASES = ["waiting", "filling", "countdown", "playing", "ended", "disposed"] as const;
export type MatchPhase = (typeof MATCH_PHASES)[number];

export const ArenaState = schema(
  {
    /** Simulation tick this state belongs to. +1 every 33.3 ms; every patch carries it. */
    serverTick: t.uint32().default(0),
    mode: t.string().default(""),
    /** Players by session id. */
    players: t.map(PlayerState),
    phase: t.string<MatchPhase>().default("waiting"),
    /**
     * The serverTick at which the phase ends, so the time left is
     * max(0, phaseEndsAt - serverTick) ticks. A match can end sooner. 0 while
     * `waiting` for a second player in a room without bots: it has no end yet.
     */
    phaseEndsAt: t.uint32().default(0),
    /** UUIDv7 of the match. Empty until it starts, and the same from then on. */
    matchId: t.string().default(""),
    mapId: t.string().default(""),
    /** Whether bots fill the room. Without them a match needs a second player. */
    botsEnabled: t.boolean().default(true),
    /** The code others join a private room with. Empty in a public room. */
    roomCode: t.string().default(""),
    zone: t.ref(ZoneState),
    /** Pickups on the map, by an id that is unique within the match. */
    pickups: t.map(PickupState),
    /** Everyone who was there when the match started, by session id. They stay here after they leave. */
    scores: t.map(ScoreState),
  },
  "ArenaState",
);
export type ArenaState = SchemaType<typeof ArenaState>;

const uint = (max: number) => z.number().int().min(0).max(max);
const finite = () => z.number().refine(Number.isFinite, "must be finite");

export const playerStateSchema = z.strictObject({
  name: z.string(),
  bot: z.boolean(),
  x: finite(),
  y: finite(),
  vx: finite(),
  vy: finite(),
  aim: z.number().min(-Math.PI).max(Math.PI),
  lastProcessedSeq: uint(UINT32_MAX),
  hp: uint(0xffff),
  alive: z.boolean(),
  shieldUntil: uint(UINT32_MAX),
  fireReadyAt: uint(UINT32_MAX),
  dashReadyAt: uint(UINT32_MAX),
  shieldReadyAt: uint(UINT32_MAX),
  dashTicksLeft: uint(0xff),
  dashX: finite(),
  dashY: finite(),
  weapon: weaponSchema,
  ammo: uint(0xff),
  reloadUntil: uint(UINT32_MAX),
  recoil: finite().min(0),
});
export type PlayerStateSnapshot = z.infer<typeof playerStateSchema>;

export const zoneStateSchema = z.strictObject({
  x: finite(),
  y: finite(),
  radius: finite().min(0),
  nextRadius: finite().min(0),
  shrinksAt: uint(UINT32_MAX),
});

export const pickupStateSchema = z.strictObject({
  kind: z.enum(PICKUP_KINDS),
  x: finite(),
  y: finite(),
});

export const scoreStateSchema = z.strictObject({
  name: z.string(),
  bot: z.boolean(),
  eliminations: uint(0xffff),
  score: uint(UINT32_MAX),
  placement: uint(0xff),
  deaths: uint(0xff),
  damageDealt: uint(UINT32_MAX),
});

export const arenaStateSchema = z.strictObject({
  serverTick: uint(UINT32_MAX),
  mode: z.string(),
  players: z.record(z.string(), playerStateSchema),
  phase: z.enum(MATCH_PHASES),
  phaseEndsAt: uint(UINT32_MAX),
  matchId: z.union([z.literal(""), z.uuidv7()]),
  mapId: z.string(),
  botsEnabled: z.boolean(),
  roomCode: z.union([z.literal(""), roomCodeSchema]),
  zone: zoneStateSchema,
  pickups: z.record(z.string(), pickupStateSchema),
  scores: z.record(z.string(), scoreStateSchema),
});
export type ArenaStateSnapshot = z.infer<typeof arenaStateSchema>;
