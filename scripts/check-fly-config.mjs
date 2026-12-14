#!/usr/bin/env node
/**
 * Validates infra/fly.game-server.toml before a deploy (S0-T09, S0-T14, R85-04).
 *
 *   node scripts/check-fly-config.mjs <fly.toml> [--out <path>]
 *
 * Hard errors (exit 1): HTTPS not forced, or no health check while using bluegreen.
 * kill_timeout problems are NOT fatal: if it is missing, invalid or above Fly's
 * 300 s maximum, a warning is logged and, with --out, a copy of the config is
 * written with kill_timeout removed so Fly falls back to its default (R85-04).
 */
import { readFileSync, writeFileSync } from "node:fs";

const FLY_MAX = 300;
const REQUIRED = 210;

const [, , file, flag, outPath] = process.argv;
if (!file) {
  console.error("usage: check-fly-config.mjs <fly.toml> [--out <path>]");
  process.exit(2);
}
const text = readFileSync(file, "utf8");
const gh = Boolean(process.env.GITHUB_ACTIONS);
const warn = (m) => console.log(gh ? `::warning title=fly.toml::${m}` : `WARNING: ${m}`);
const fail = (m) => console.log(gh ? `::error title=fly.toml::${m}` : `ERROR: ${m}`);

const top = (key) => text.match(new RegExp(`^${key}\\s*=\\s*"?([^"\\n#]+?)"?\\s*(#.*)?$`, "m"))?.[1]?.trim();
const any = (key) => text.match(new RegExp(`^\\s*${key}\\s*=\\s*"?([^"\\n#]+?)"?\\s*(#.*)?$`, "m"))?.[1]?.trim();

let errors = 0;
let fallback = false;

const kt = top("kill_timeout");
const ktNum = kt === undefined ? NaN : Number(kt);
if (!Number.isInteger(ktNum) || ktNum <= 0) {
  warn(`kill_timeout is missing or invalid (${kt ?? "unset"}); Fly's 5 s default applies. Matches will not finish on deploy.`);
  fallback = kt !== undefined;
} else if (ktNum > FLY_MAX) {
  warn(`kill_timeout = ${ktNum} exceeds Fly's ${FLY_MAX} s maximum and is unsupported; falling back to the default timeout.`);
  fallback = true;
} else if (ktNum < REQUIRED) {
  warn(`kill_timeout = ${ktNum} is below the ${REQUIRED} s a full match needs (SRS §11).`);
}

const envKt = any("KILL_TIMEOUT_S");
if (Number.isInteger(ktNum) && envKt !== undefined && Number(envKt) !== ktNum) {
  warn(`[env] KILL_TIMEOUT_S (${envKt}) does not match kill_timeout (${ktNum}).`);
}

if (any("force_https") !== "true") {
  fail("http_service.force_https must be true (HTTPS/WSS only, SEC-01).");
  errors++;
}
const strategy = any("strategy");
if (strategy === "bluegreen" && !/\[\[http_service\.checks\]\]|\[\[services\.http_checks\]\]|\[checks\./.test(text)) {
  fail("bluegreen deploys require at least one health check.");
  errors++;
}

if (outPath && flag === "--out") {
  const out = fallback ? text.replace(/^kill_timeout\s*=.*$/m, "# kill_timeout removed by check-fly-config (unsupported value); Fly default applies") : text;
  writeFileSync(outPath, out);
  console.log(`Wrote deploy config to ${outPath}${fallback ? " (kill_timeout fallback applied)" : ""}.`);
}

if (errors) process.exit(1);
console.log(`fly config OK: kill_timeout=${kt ?? "default"}, strategy=${strategy ?? "rolling"}, force_https=true`);
