/**
 * The result of a match (GAME-10, S5-T08). The server sends it to everyone in the
 * room once, as MATCH_SUMMARY_MESSAGE, when the match ends. Once
 * it is stored, GET /api/matches/:id serves it as a MatchDetail (api.ts).
 */
import { z } from "zod";
import { UINT32_MAX, uint32 } from "./inputMsg.js";
import { weaponSchema } from "./weapon.js";

/** Colyseus message type of MatchSummary (server to client). */
export const MATCH_SUMMARY_MESSAGE = "match_summary";

/** Every bot's display name starts with this. */
export const BOT_LABEL = "[BOT]";
export function botDisplayName(name: string): string {
  return `${BOT_LABEL} ${name}`;
}

const participantFields = z.strictObject({
  /** The id used in ArenaState.players and .scores. */
  id: z.string(),
  name: z.string(),
  bot: z.boolean(),
  weapon: weaponSchema,
  /** 1 is the best. Equal participants share a placement. */
  placement: z.number().int().min(1).max(0xff),
  score: uint32(),
  eliminations: uint32(),
  /** 1 if they were eliminated or left, 0 if they were in it to the end. */
  deaths: z.number().int().min(0).max(1),
  damageDealt: uint32(),
});
const onlyBotsAreLabelled = [({ name, bot }: { name: string; bot: boolean }) => name.startsWith(BOT_LABEL) === bot, "bots, and only bots, carry the label"] as const;
const participantSummarySchema = participantFields.refine(...onlyBotsAreLabelled);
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

/** The name shown for a human without an account. */
export const GUEST_NAME = "Guest";

/** A stored match. The live summary plus what is known once it is recorded. */
export const matchDetailSchema = matchSummarySchema.extend({
  /** `abandoned`: every human left, and the bots didn't play on. */
  endReason: z.enum([...matchSummarySchema.shape.endReason.options, "abandoned"]),
  /** ISO 8601. */
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime(),
  participants: z.array(
    participantFields
      .extend({
        /** Only unique within the match. Not the id of the live summary. */
        id: z.string(),
        /** For the link to the profile. Null for bots and for guests, whose `name` is GUEST_NAME. */
        username: z.string().nullable(),
        /** Null if this match didn't change the player's rating. */
        ratingBefore: z.number().nullable(),
        ratingAfter: z.number().nullable(),
      })
      .refine(...onlyBotsAreLabelled),
  ),
});
export type MatchDetail = z.infer<typeof matchDetailSchema>;
