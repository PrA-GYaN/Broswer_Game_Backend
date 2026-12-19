/**
 * Arena state (S1-T08, S1-T11): what the game server synchronises to clients.
 *
 * ArenaState is the Colyseus schema the room sends as binary deltas at 20 Hz.
 * arenaStateSchema is the same shape as a strict Zod schema, for checking a
 * decoded snapshot (`room.state.toJSON()`).
 *
 * Positions are float64 so clients receive the simulation's exact numbers;
 * prediction and reconciliation (S2) compare them bit for bit.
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

const finite = () => z.number().refine(Number.isFinite, "must be finite");

export const playerStateSchema = z.strictObject({
  x: finite(),
  y: finite(),
  vx: finite(),
  vy: finite(),
  aim: z.number().min(-Math.PI).max(Math.PI),
  lastProcessedSeq: z.number().int().min(0).max(UINT32_MAX),
});
export type PlayerStateSnapshot = z.infer<typeof playerStateSchema>;

export const arenaStateSchema = z.strictObject({
  serverTick: z.number().int().min(0).max(UINT32_MAX),
  mode: z.string(),
  players: z.record(z.string(), playerStateSchema),
});
export type ArenaStateSnapshot = z.infer<typeof arenaStateSchema>;
