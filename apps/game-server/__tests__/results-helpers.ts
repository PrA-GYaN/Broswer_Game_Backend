/** Finished matches for tests that don't play them. */
import type { MatchResult } from "@arena/db";
import { newMatchId } from "../src/rooms/matchId.js";

/** A match between these users, best first, who score 100, 200, ... Null is a bot. */
export function resultOf(players: ReadonlyArray<string | null>, { mode = "ffa", endedAt = new Date() } = {}): MatchResult {
  return {
    id: newMatchId(),
    region: "test",
    mode,
    map: "arena-01",
    seed: 1,
    startedAt: new Date(endedAt.getTime() - 60_000),
    endedAt,
    durationMs: 60_000,
    endReason: "time",
    serverVersion: null,
    players: players.map((userId, i) => ({ userId, botName: userId === null ? "[BOT] Rook" : null, weapon: "laser", placement: i + 1, score: 100 * (i + 1), eliminations: 0, deaths: 0, damageDealt: 0 })),
  };
}
