/** Where rooms hand in their results. A room is gone 10 s after its match, so the recording happens elsewhere. */
import type { MatchResult } from "@arena/db";

export type ResultSink = (result: MatchResult) => void;

let current: ResultSink | undefined;

/** createGameServer sets this before the server listens. Without it, as in most room tests, results are dropped. */
export function setResultSink(sink: ResultSink | undefined): void {
  current = sink;
}

/** Hands in a finished match. One without a human is of no interest to anybody (Q-13). */
export function submitResult(result: MatchResult): void {
  if (result.players.some((p) => p.botName === null)) current?.(result);
}
