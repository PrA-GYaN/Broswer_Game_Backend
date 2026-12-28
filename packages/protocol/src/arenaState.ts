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
 * so a client can rebuild that state and predict its own dash, shield and fire
 * rate from it. They only go from the server to clients.
 */
import { schema, t, type SchemaType } from "@colyseus/schema";
import { z } from "zod";
import { UINT32_MAX } from "./inputMsg.js";

export const PlayerState = schema(
  {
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
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

export const ArenaState = schema(
  {
    /** Simulation tick this state belongs to. +1 every 33.3 ms; every patch carries it. */
    serverTick: t.uint32().default(0),
    mode: t.string().default(""),
    /** Players by session id. */
    players: t.map(PlayerState),
  },
  "ArenaState",
);
export type ArenaState = SchemaType<typeof ArenaState>;

const uint = (max: number) => z.number().int().min(0).max(max);
const finite = () => z.number().refine(Number.isFinite, "must be finite");

export const playerStateSchema = z.strictObject({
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
});
export type PlayerStateSnapshot = z.infer<typeof playerStateSchema>;

export const arenaStateSchema = z.strictObject({
  serverTick: uint(UINT32_MAX),
  mode: z.string(),
  players: z.record(z.string(), playerStateSchema),
});
export type ArenaStateSnapshot = z.infer<typeof arenaStateSchema>;
