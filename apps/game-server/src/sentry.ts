/**
 * Sentry error reporting for the game server (OBS-02, S1-T14).
 *
 * instrument.ts passes these options to Sentry.init before any other module
 * loads. Without SENTRY_DSN nothing is sent (local dev, CI, tests).
 */
import type { GameServerEnv } from "@arena/config/env";
import type { ErrorEvent, NodeOptions } from "@sentry/node";
import { createScrub, type Scrub } from "./access/scrub.js";

export type SentryEnv = Pick<GameServerEnv, "NODE_ENV" | "SENTRY_DSN" | "SENTRY_RELEASE" | "RENDER_GIT_COMMIT">;

/** The release events are tagged with: SENTRY_RELEASE, else the git SHA Render is running. */
export function releaseFrom(env: Pick<SentryEnv, "SENTRY_RELEASE" | "RENDER_GIT_COMMIT">): string | undefined {
  return env.SENTRY_RELEASE ?? env.RENDER_GIT_COMMIT;
}

/** Removes what a request carried (headers, cookies, body, query) and any secret left in the rest. */
export function scrubEvent(event: ErrorEvent, scrub: Scrub): ErrorEvent {
  const { request, ...rest } = event;
  const kept = request ? { ...rest, request: { method: request.method, url: request.url?.split("?")[0] } } : rest;
  return JSON.parse(scrub(JSON.stringify(kept))) as ErrorEvent;
}

/** Options for Sentry.init, or undefined when SENTRY_DSN is unset. */
export function sentryOptions(env: SentryEnv, scrub: Scrub = createScrub()): NodeOptions | undefined {
  if (!env.SENTRY_DSN) return undefined;
  return {
    dsn: env.SENTRY_DSN,
    release: releaseFrom(env),
    environment: env.NODE_ENV,
    beforeSend: (event) => scrubEvent(event, scrub),
    // Errors only: no tracesSampleRate, so tracing stays off. Render's health
    // check and the keep-alive cron call /healthz all day and would use up the
    // free plan's span quota.
  };
}
