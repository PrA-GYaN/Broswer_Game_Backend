/**
 * The result of a match (GAME-10, S5-T08). The server sends it to everyone in the
 * room once, as MATCH_SUMMARY_MESSAGE, when the match ends. It is not stored yet (S6).
 */
import { z } from "zod";
import { UINT32_MAX, uint32 } from "./inputMsg.js";

/** Colyseus message type of MatchSummary (server to client). */
export const MATCH_SUMMARY_MESSAGE = "match_summary";

/** Every bot's display name starts with this. */
export const BOT_LABEL = "[BOT]";
export function botDisplayName(name: string): string {
  return `${BOT_LABEL} ${name}`;
}

const participantSummarySchema = z
  .strictObject({
    /** The id used in ArenaState.players and .scores. */
    id: z.string(),
    name: z.string(),
    bot: z.boolean(),
    /** 1 is the best. Equal participants share a placement. */
    placement: z.number().int().min(1).max(0xff),
    score: uint32(),
    eliminations: uint32(),
    /** 1 if they were eliminated or left, 0 if they were in it to the end. */
    deaths: z.number().int().min(0).max(1),
    damageDealt: uint32(),
  })
  .refine(({ name, bot }) => name.startsWith(BOT_LABEL) === bot, "bots, and only bots, carry the label");
export type ParticipantSummary = z.infer<typeof participantSummarySchema>;

export const matchSummarySchema = z.strictObject({
  matchId: z.uuidv7(),
  mode: z.string(),
  mapId: z.string(),
  /** `elimination`: at most one was left. `time`: the 3 minutes were over. */
  endReason: z.enum(["elimination", "time"]),
  durationMs: z.number().min(0).max(UINT32_MAX),
  /** Best placement first. Includes everyone who left during the match. */
  participants: z.array(participantSummarySchema),
});
export type MatchSummary = z.infer<typeof matchSummarySchema>;
