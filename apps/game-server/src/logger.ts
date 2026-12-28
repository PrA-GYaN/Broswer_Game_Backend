/**
 * Structured logs for the game server (SRS §13, OBS-01, S1-T14).
 *
 * Pino writes one JSON object per line to stdout: Render's log view shows
 * them and they can be searched by field. Every line carries `service` and
 * `release` (the git SHA, as for Sentry). Room lines add `roomName`, `roomId`
 * and `matchId`, and player lines add `sessionId` and `userId` (see
 * rooms/ArenaRoom.ts). `matchId` is null until the match starts. `userId` comes
 * from the verified game token. Every line is scrubbed of secrets (access/scrub.ts).
 */
import { pino, type DestinationStream, type LevelWithSilent, type Logger } from "pino";
import { createScrub, type Scrub } from "./access/scrub.js";

export type { Logger };

export interface LoggerOptions {
  level?: LevelWithSilent;
  /** Git SHA of the running deploy. */
  release?: string;
  /** Removes secrets from each line. index.ts passes one that also knows this server's own secrets. */
  scrub?: Scrub;
}

export function createLogger(options: LoggerOptions = {}, destination?: DestinationStream): Logger {
  return pino(
    {
      level: options.level ?? "info",
      base: { service: "game-server", release: options.release ?? null },
      timestamp: pino.stdTimeFunctions.isoTime,
      // "level":"info" rather than "level":30, so the logs read without a lookup table.
      formatters: { level: (label) => ({ level: label }) },
      hooks: { streamWrite: options.scrub ?? createScrub() },
    },
    destination,
  );
}

let root = createLogger();

/** The process-wide logger. Rooms derive their child loggers from it. */
export function rootLogger(): Logger {
  return root;
}

/** Replaces the process-wide logger: index.ts does this at startup, tests to capture lines. */
export function setRootLogger(logger: Logger): void {
  root = logger;
}
