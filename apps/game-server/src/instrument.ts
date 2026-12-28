/**
 * Starts Sentry before anything else (OBS-02). Loaded with
 *   node --import ./dist/instrument.js dist/index.js
 * so Sentry can hook into modules such as http and express as they load.
 * Does nothing when SENTRY_DSN is unset.
 */
import { gameServerEnvSchema, loadEnvOrExit } from "@arena/config/env";
import * as Sentry from "@sentry/node";
import { createScrub } from "./access/scrub.js";
import { sentryOptions } from "./sentry.js";

const env = loadEnvOrExit(
  gameServerEnvSchema.pick({ NODE_ENV: true, SENTRY_DSN: true, SENTRY_RELEASE: true, RENDER_GIT_COMMIT: true }),
  "game-server",
);
const options = sentryOptions(env, createScrub(process.env));
if (options) Sentry.init(options);
