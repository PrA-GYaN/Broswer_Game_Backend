/**
 * Sentry error reporting for the game server (OBS-02, S1-T14).
 *
 * instrument.ts passes these options to Sentry.init before any other module
 * loads. Without SENTRY_DSN nothing is sent (local dev, CI, tests).
 */
import type { GameServerEnv } from "@arena/config/env";
import type { NodeOptions } from "@sentry/node";

export type SentryEnv = Pick<GameServerEnv, "NODE_ENV" | "SENTRY_DSN" | "SENTRY_RELEASE" | "RENDER_GIT_COMMIT">;

/** The release events are tagged with: SENTRY_RELEASE, else the git SHA Render is running. */
export function releaseFrom(env: Pick<SentryEnv, "SENTRY_RELEASE" | "RENDER_GIT_COMMIT">): string | undefined {
  return env.SENTRY_RELEASE ?? env.RENDER_GIT_COMMIT;
}

/** Options for Sentry.init, or undefined when SENTRY_DSN is unset. */
export function sentryOptions(env: SentryEnv): NodeOptions | undefined {
  if (!env.SENTRY_DSN) return undefined;
  return {
    dsn: env.SENTRY_DSN,
    release: releaseFrom(env),
    environment: env.NODE_ENV,
    // Errors only: no tracesSampleRate, so tracing stays off. Render's health
    // check and the keep-alive cron call /healthz all day and would use up the
    // free plan's span quota.
  };
}
