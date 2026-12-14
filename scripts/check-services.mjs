#!/usr/bin/env node
/**
 * Checks that the production Postgres and Redis answer, using the same clients
 * the apps use (pg from packages/db, ioredis from apps/game-server).
 *
 *   DATABASE_URL=... REDIS_URL=... node scripts/check-services.mjs
 *
 * `pnpm check:services` runs this with the values from .env.production. It never
 * starts a game server, so it cannot register a process in a live Redis.
 */
import { createRequire } from "node:module";

const { Client } = createRequire(new URL("../packages/db/package.json", import.meta.url))("pg");
const { Redis } = createRequire(new URL("../apps/game-server/package.json", import.meta.url))("ioredis");

const TIMEOUT_MS = 10_000;

// pg prints a long notice for sslmode=require; checkPostgres explains it in one line instead.
process.removeAllListeners("warning");
process.on("warning", (w) => {
  if (!/SSL modes/.test(w.message)) console.warn(`  (warning) ${w.message}`);
});
const ok = (m) => console.log(`  \x1b[32m✔\x1b[0m ${m}`);
const warn = (m) => console.log(`  \x1b[33m!\x1b[0m ${m}`);
const hint = (m) => m && console.log(`    \x1b[2m→ ${m}\x1b[0m`);
let failures = 0;
const fail = (m) => {
  console.log(`  \x1b[31m✘\x1b[0m ${m}`);
  failures++;
};

const masked = (u) =>
  `${u.protocol}//${u.username || u.password ? `${u.username}${u.password ? ":****" : ""}@` : ""}${u.host}${u.pathname}${u.search}`;
/** pg reports some failures (e.g. refused on IPv4 and IPv6) as an AggregateError with an empty message. */
const describe = (err) => err.message || err.errors?.map((e) => e.message).join("; ") || err.code || String(err);
const isLocal = (u) => ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
const ENCODE_TIP = "write @ : / # ? % in the password as %40 %3A %2F %23 %3F %25";

/** Validates one variable and returns it as a URL, or undefined after reporting why not. */
function parse(name, protocols) {
  const raw = process.env[name];
  if (!raw) return void fail(`${name} is not set.`);
  if (/YOUR-|<[^>]*>/.test(raw)) return void fail(`${name} still has a placeholder (YOUR-… or <…>). Put the real value in.`);
  let url;
  try {
    url = new URL(raw);
  } catch {
    return void fail(`${name} is not a valid URL. If the password has special characters, ${ENCODE_TIP}.`);
  }
  if (!protocols.includes(url.protocol)) {
    return void fail(`${name} must start with ${protocols.map((p) => `${p}//`).join(" or ")} (it starts with ${url.protocol}//).`);
  }
  console.log(`  ${name} = ${masked(url)}`);
  return url;
}

function withTimeout(promise, ms, what) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms / 1000} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function pgHint(err) {
  const m = `${err.code ?? ""} ${err.message}`;
  if (/self[- ]signed certificate|unable to verify|UNABLE_TO_GET_ISSUER/i.test(m))
    return "Node does not trust the server's certificate. Change sslmode=require to sslmode=no-verify (still encrypted; the certificate is not checked).";
  if (/password authentication failed/i.test(m))
    return `Wrong password. Check it (or reset it in Supabase → Project settings → Database), and ${ENCODE_TIP}.`;
  if (/tenant or user not found/i.test(m))
    return "The Supabase pooler does not know this user, or the project is paused. The username must be postgres.<project-ref>: copy the string from Supabase → Connect → Session pooler.";
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return `Host name not found. Check the host, and ${ENCODE_TIP}.`;
  if (/ECONNREFUSED/.test(m)) return "Nothing is listening on that host and port.";
  if (/timeout|ETIMEDOUT/i.test(m))
    return "No answer. Check the port (5432), and that the project isn't paused (Supabase pauses free projects after a week without activity).";
  if (/does not support SSL/i.test(m)) return "This server has no SSL. Remove sslmode from the URL (only acceptable for a local database).";
  return undefined;
}

function redisHint(err) {
  const m = `${err.code ?? ""} ${err.message}`;
  if (/WRONGPASS|NOAUTH|invalid password/i.test(m)) return "Wrong password/token. Copy it again from the Upstash console.";
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return "Host name not found. Check the host in REDIS_URL.";
  if (/ECONNREFUSED/.test(m)) return "Nothing is listening on that host and port.";
  if (/ECONNRESET|Connection is closed|socket hang up|EPIPE/i.test(m))
    return "The server closed the connection. Managed Redis needs rediss:// (TLS); also check the port.";
  if (/timed out|ETIMEDOUT/i.test(m)) return "No answer. Check the host and port.";
  return undefined;
}

async function checkPostgres() {
  console.log("\nPostgres");
  const url = parse("DATABASE_URL", ["postgres:", "postgresql:"]);
  if (!url) return;
  const sslmode = url.searchParams.get("sslmode");
  if (!sslmode && !isLocal(url)) warn("No sslmode in the URL, so the connection isn't encrypted. Add ?sslmode=require.");
  if (url.port === "6543")
    warn("Port 6543 is Supabase's transaction pooler (meant for Vercel). The game server should use the session pooler on port 5432.");

  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: TIMEOUT_MS });
  try {
    await withTimeout(client.connect(), TIMEOUT_MS + 2_000, "Connecting");
    const { rows } = await client.query("select current_setting('server_version') as version");
    ok(`Connected: PostgreSQL ${rows[0].version}`);
    if (sslmode === "require")
      hint("pg checks the certificate even for sslmode=require, and it passed. You can write sslmode=verify-full to say so explicitly.");
  } catch (err) {
    fail(`Could not connect: ${describe(err)}`);
    hint(pgHint(err));
  } finally {
    await client.end().catch(() => {});
  }
}

async function checkRedis() {
  console.log("\nRedis");
  const url = parse("REDIS_URL", ["redis:", "rediss:"]);
  if (!url) return;
  if (url.protocol === "redis:" && !isLocal(url))
    return void fail("Use rediss:// (TLS). Upstash and other managed Redis services only accept encrypted connections.");

  const opts = { lazyConnect: true, connectTimeout: TIMEOUT_MS, maxRetriesPerRequest: 0, enableOfflineQueue: false, retryStrategy: () => null };
  const pub = new Redis(process.env.REDIS_URL, opts);
  const sub = new Redis(process.env.REDIS_URL, opts);
  // ioredis reports some failures (e.g. WRONGPASS) only as an "error" event, then just
  // "Connection is closed" to the caller, so keep the first real error for the report.
  let firstError;
  for (const c of [pub, sub]) c.on("error", (err) => (firstError ??= err));
  try {
    await withTimeout(pub.connect(), TIMEOUT_MS + 2_000, "Connecting");
    ok(`Connected: PING → ${await pub.ping()}`);

    await withTimeout(sub.connect(), TIMEOUT_MS + 2_000, "Connecting the subscriber");
    const channel = `arena:check-services:${process.pid}:${Date.now()}`;
    const received = new Promise((resolve) => sub.on("message", (ch) => ch === channel && resolve()));
    await sub.subscribe(channel);
    await pub.publish(channel, "ping");
    await withTimeout(received, 5_000, "Waiting for the pub/sub message");
    ok("Pub/sub works (Colyseus RedisPresence needs it)");
  } catch (err) {
    const cause = firstError ?? err;
    fail(describe(cause));
    hint(redisHint(cause));
  } finally {
    pub.disconnect();
    sub.disconnect();
  }
}

await checkPostgres();
await checkRedis();
console.log();
if (failures) {
  console.log(`  \x1b[31m✘\x1b[0m ${failures} problem${failures > 1 ? "s" : ""} found.`);
  process.exit(1);
}
ok("Postgres and Redis are both ready.");
process.exit(0);
