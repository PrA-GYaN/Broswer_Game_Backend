#!/usr/bin/env node
/**
 * Validates the game-server service in render.yaml (CI structure job, R85-04).
 *
 *   node scripts/check-render-config.mjs [render.yaml]
 *
 * Errors (exit 1): not a Docker web service, a missing Dockerfile or health
 * check, a shutdown delay outside Render's 1-300 s range, or a shutdown delay
 * on the free plan (Render rejects the Blueprint).
 * Warnings: a paid-plan shutdown delay below what a full match needs, or
 * KILL_TIMEOUT_S not matching the delay in effect (the server would plan its
 * drain on the wrong budget).
 */
import { existsSync, readFileSync } from "node:fs";

const REQUIRED = 210;
const file = process.argv[2] ?? "render.yaml";
const text = readFileSync(file, "utf8");
const gh = Boolean(process.env.GITHUB_ACTIONS);
const warn = (m) => console.log(gh ? `::warning title=render.yaml::${m}` : `WARNING: ${m}`);
let errors = 0;
const fail = (m) => {
  console.log(gh ? `::error title=render.yaml::${m}` : `ERROR: ${m}`);
  errors++;
};

/** First `key: value` in the file, ignoring quotes and trailing comments. */
const field = (key) => text.match(new RegExp(`^\\s*-?\\s*${key}:\\s*"?([^"#\\n]*?)"?\\s*(#.*)?$`, "m"))?.[1];
/** Value of an envVars entry: `- key: NAME` followed by `value: ...`. */
const envVar = (name) => text.match(new RegExp(`-\\s*key:\\s*${name}\\b[^\\n]*\\n\\s*value:\\s*"?([^"#\\n]*?)"?\\s*(#.*)?$`, "m"))?.[1];

if (field("type") !== "web") fail("the service must be `type: web` (it serves HTTP and WebSockets).");
if (field("runtime") !== "docker") fail("the service must use `runtime: docker`.");

const dockerfile = field("dockerfilePath");
if (!dockerfile) fail("dockerfilePath is missing.");
else if (!existsSync(dockerfile)) fail(`dockerfilePath ${dockerfile} does not exist.`);

if (!field("healthCheckPath")?.startsWith("/")) fail("healthCheckPath is missing (zero-downtime deploys need it).");

const free = field("plan") === "free";
const delayRaw = field("maxShutdownDelaySeconds");
const delay = Number(delayRaw);
if (delayRaw === undefined) {
  // On the free plan the 30 s default is a known, documented limit (render.yaml), not a warning.
  if (!free) warn(`maxShutdownDelaySeconds is not set; Render's 30 s default applies and matches will be cut short on deploy.`);
} else if (free) {
  fail(`maxShutdownDelaySeconds is not supported on the free plan (Render rejects the Blueprint). Remove it; the delay is fixed at 30 s.`);
} else if (!Number.isInteger(delay) || delay < 1 || delay > 300) {
  fail(`maxShutdownDelaySeconds = ${delayRaw} is outside Render's 1-300 s range.`);
} else if (delay < REQUIRED) {
  warn(`maxShutdownDelaySeconds = ${delay} is below the ${REQUIRED} s a full match needs (SRS §11).`);
}

const effectiveDelay = delayRaw ?? "30";
const kill = envVar("KILL_TIMEOUT_S");
if (kill !== effectiveDelay) {
  warn(`KILL_TIMEOUT_S (${kill ?? "unset"}) does not match the ${effectiveDelay} s shutdown delay Render applies.`);
}

if (errors) process.exit(1);
console.log(
  `render.yaml OK: ${field("name")} (${field("plan") ?? "default plan"}, ${field("region") ?? "oregon"}), ` +
    `health check ${field("healthCheckPath")}, shutdown delay ${effectiveDelay}s${delayRaw ? "" : " (Render default)"}, ` +
    `deploys on ${field("autoDeployTrigger") ?? "commit"}`,
);
