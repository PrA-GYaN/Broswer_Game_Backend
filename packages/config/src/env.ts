/**
 * Server-side environment parsing (PLT-02, PLT-05, R85-01, R85-03).
 *
 * Every server process parses its environment once at startup. Missing or
 * invalid variables stop the process with one message that names all of them.
 */
import { z } from "zod";

/** Empty strings (e.g. `FOO=` in a .env file) count as "not set". */
const optionalString = () =>
  z.preprocess((v) => (v === "" ? undefined : v), z.string().optional());
const requiredString = () =>
  z.preprocess((v) => (v === "" ? undefined : v), z.string({ error: "is required but not set" }).min(1));
const url = (protocols: readonly string[]) =>
  z.string().refine((v) => {
    try {
      return protocols.includes(new URL(v).protocol);
    } catch {
      return false;
    }
  }, `must be a URL using ${protocols.join(" or ")}`);
const requiredUrl = (protocols: readonly string[]) => requiredString().pipe(url(protocols));
const optionalUrl = (protocols: readonly string[]) => optionalString().pipe(url(protocols).optional());

const nodeEnv = z.enum(["development", "test", "production"]).default("development");

/** How far in the past clients draw other players, in ms (SRS §7.5). */
export const DEFAULT_INTERP_DELAY_MS = 120;

/** Strips PEM armour and line breaks (also ones written as "\\n"), which leaves the base64 body. */
const keyBody = (key: string) => key.replace(/-----[A-Z ]+-----/g, "").replace(/\\n|\s/g, "");
const isKeyBody = (body: string) => /^[A-Za-z0-9+/]{40,}={0,2}$/.test(body);
const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** `{"<kid>": "<public key>"}`: every key whose tokens are accepted, normally the current and the previous one. */
const publicKeys = z.string().transform((raw, ctx): Record<string, string> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const keys = z.record(z.string().regex(KEY_ID), z.string().transform(keyBody).refine(isKeyBody)).safeParse(parsed);
  if (keys.success && Object.keys(keys.data).length > 0) return keys.data;
  // Doesn't repeat the value: a private key pasted here by mistake must not end up in a log.
  ctx.addIssue({ code: "custom", message: 'must be a JSON object of key ids and Ed25519 public keys, like {"k1":"MCowBQ..."}' });
  return z.NEVER;
});

/** Comma-separated origins, like https://example.com. */
const origins = z.string().transform((raw, ctx): string[] => {
  const list = raw.split(",").map((origin) => origin.trim()).filter(Boolean);
  const isOrigin = (value: string) => URL.canParse(value) && /^https?:$/.test(new URL(value).protocol) && new URL(value).origin === value;
  if (list.length > 0 && list.every(isOrigin)) return list;
  ctx.addIssue({ code: "custom", message: "must be a comma-separated list of origins like https://example.com, without a path or a slash at the end" });
  return z.NEVER;
});

const perMinute = (fallback: number) => z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().positive().default(fallback));

/** apps/game-server (SRS §16). */
export const gameServerEnvSchema = z.object({
  NODE_ENV: nodeEnv,
  PORT: z.coerce.number().int().positive().default(2567),
  REDIS_URL: requiredUrl(["redis:", "rediss:"]),
  DATABASE_URL: requiredUrl(["postgres:", "postgresql:"]),
  /** Signs the session cookies and session tokens (Better Auth). */
  BETTER_AUTH_SECRET: requiredString().pipe(z.string().min(32, "must have at least 32 characters")),
  /** The address browsers reach /api/auth on. OAuth callbacks go to <this>/api/auth/callback/<provider>. */
  BETTER_AUTH_URL: requiredUrl(["https:", "http:"]),
  GOOGLE_CLIENT_ID: optionalString(),
  GOOGLE_CLIENT_SECRET: optionalString(),
  GITHUB_CLIENT_ID: optionalString(),
  GITHUB_CLIENT_SECRET: optionalString(),
  /** Ed25519 private key (PKCS#8) that signs game tokens, and the id of its public key. Secret. */
  GAME_TOKEN_PRIVATE_KEY: requiredString().pipe(z.string().transform(keyBody).refine(isKeyBody, "must be an Ed25519 private key in PKCS#8 (PEM or its base64 body)")),
  GAME_TOKEN_KID: requiredString().pipe(z.string().regex(KEY_ID, "may only have letters, digits, dots, _ and -")),
  GAME_TOKEN_PUBLIC_KEYS: requiredString().pipe(publicKeys),
  GAME_TOKEN_AUDIENCE: z.preprocess((v) => (v === "" ? undefined : v), z.string().default("game")),
  /** Websites that may call this server from a browser. */
  ALLOWED_ORIGINS: requiredString().pipe(origins),
  /**
   * Header in which the hosting proxy puts the client's address, for the rate limits.
   * Only name one that the proxy always overwrites. Unset: the address of the connection.
   */
  CLIENT_IP_HEADER: optionalString().pipe(z.string().toLowerCase().optional()),
  /** Requests per minute. The first three count per client address, the last per user. */
  RATE_LIMIT_API_PER_MIN: perMinute(120),
  RATE_LIMIT_SIGN_IN_PER_MIN: perMinute(10),
  RATE_LIMIT_JOIN_PER_MIN: perMinute(30),
  RATE_LIMIT_TOKEN_PER_MIN: perMinute(20),
  /** How good the bots are. The names are bot-brain's BOT_DIFFICULTIES. */
  BOT_DIFFICULTY: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["easy", "normal", "hard"]).default("normal")),
  /**
   * Switch for the hidden 3D mode, which only bots play. `on`: the server runs it once
   * after it has started, and /stats shows what a tick costs. Read at the start only.
   */
  FPS_BOT_MATCH: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["on", "off"]).default("off")),
  // Optional until more than one machine runs (ADR-010).
  GAME_SERVER_PUBLIC_ADDRESS: optionalString(),
  /** Sentry project DSN (OBS-02). Unset: errors are only logged (local dev, CI). */
  SENTRY_DSN: optionalUrl(["https:", "http:"]),
  /** Release that Sentry events are tagged with. Defaults to RENDER_GIT_COMMIT. */
  SENTRY_RELEASE: optionalString(),
  /** Minimum level of the structured logs (OBS-01). Defaults to info. */
  LOG_LEVEL: optionalString().pipe(z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).optional()),
  /** Interpolation delay of the clients in ms; part of the limit on lag compensation (SRS §7.6). */
  INTERP_DELAY: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().nonnegative().default(DEFAULT_INTERP_DELAY_MS)),
  /** Where this server runs; recorded with every match. See regionFrom. */
  REGION: optionalString(),
  /** Mirror of fly.toml `kill_timeout`, so the process knows its drain budget (R85-04). */
  KILL_TIMEOUT_S: optionalString(),
  // Injected by Render at runtime: the git SHA of the running deploy.
  RENDER_GIT_COMMIT: optionalString(),
  // Injected by Fly.io at runtime.
  FLY_MACHINE_ID: optionalString(),
  FLY_REGION: optionalString(),
  FLY_APP_NAME: optionalString(),
});
export type GameServerEnv = z.infer<typeof gameServerEnvSchema>;

/** gameServerEnvSchema plus the rules between variables. Separate, because a refined schema has no `pick`. */
export const gameServerStartupSchema = gameServerEnvSchema.superRefine((env, ctx) => {
  const problem = (variable: string, message: string) => ctx.addIssue({ code: "custom", path: [variable], message });
  for (const provider of ["GOOGLE", "GITHUB"] as const) {
    const [id, secret] = [`${provider}_CLIENT_ID`, `${provider}_CLIENT_SECRET`] as const;
    if (env[id] && !env[secret]) problem(secret, `is required when ${id} is set`);
    if (env[secret] && !env[id]) problem(id, `is required when ${secret} is set`);
  }
  if (!Object.hasOwn(env.GAME_TOKEN_PUBLIC_KEYS, env.GAME_TOKEN_KID)) {
    problem("GAME_TOKEN_PUBLIC_KEYS", "must contain the key named by GAME_TOKEN_KID");
  }
});

/** The admin commands (ban, unban, kick), which run outside the server. */
export const adminEnvSchema = gameServerEnvSchema.pick({ DATABASE_URL: true, REDIS_URL: true });

/** The region this server runs in: REGION, else the one Fly.io injects, else "local". */
export function regionFrom(env: Pick<GameServerEnv, "REGION" | "FLY_REGION">): string {
  return env.REGION ?? env.FLY_REGION ?? "local";
}

export class EnvValidationError extends Error {
  readonly problems: ReadonlyArray<{ variable: string; message: string }>;

  constructor(service: string, problems: ReadonlyArray<{ variable: string; message: string }>) {
    const lines = problems.map((p) => `  - ${p.variable}: ${p.message}`);
    super(
      `[${service}] Invalid environment configuration:\n${lines.join("\n")}\n` +
        `See .env.example for the full list of variables.`,
    );
    this.name = "EnvValidationError";
    this.problems = problems;
  }
}

type EnvSource = Record<string, string | undefined>;

/** Parse `source` against `schema`; throws EnvValidationError listing every problem. */
export function parseEnv<S extends z.ZodType>(
  schema: S,
  service: string,
  source: EnvSource = process.env,
): z.infer<S> {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => ({
    variable: issue.path.map(String).join(".") || "(root)",
    message: issue.message,
  }));
  throw new EnvValidationError(service, problems);
}

/** Like parseEnv, but prints the error and exits with code 1 (for process entry points). */
export function loadEnvOrExit<S extends z.ZodType>(
  schema: S,
  service: string,
  source: EnvSource = process.env,
): z.infer<S> {
  try {
    return parseEnv(schema, service, source);
  } catch (err) {
    if (err instanceof EnvValidationError) {
      console.error(err.message);
      process.exit(1);
    }
    throw err;
  }
}

/** Fly.io limits for kill_timeout (docs.fly.io/reference/configuration). */
export const FLY_DEFAULT_KILL_TIMEOUT_S = 5;
export const FLY_MAX_KILL_TIMEOUT_S = 300;
/** SRS §11: 10 s wait + 5 s countdown + 180 s match + 10 s results + margin. */
export const REQUIRED_KILL_TIMEOUT_S = 210;

export interface DrainBudget {
  seconds: number;
  warning?: string;
}

/**
 * Resolve how long a draining process may wait for matches to finish (R85-04).
 * An unset, invalid or unsupported value falls back to Fly's default with a warning.
 */
export function resolveDrainBudget(raw: string | undefined): DrainBudget {
  const value = raw === undefined ? NaN : Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    return {
      seconds: FLY_DEFAULT_KILL_TIMEOUT_S,
      warning: `KILL_TIMEOUT_S is unset or invalid (${raw ?? "unset"}); falling back to the Fly default of ${FLY_DEFAULT_KILL_TIMEOUT_S}s. Running matches may be cut short on deploy.`,
    };
  }
  if (value > FLY_MAX_KILL_TIMEOUT_S) {
    return {
      seconds: FLY_DEFAULT_KILL_TIMEOUT_S,
      warning: `KILL_TIMEOUT_S=${value} exceeds Fly's maximum of ${FLY_MAX_KILL_TIMEOUT_S}s and is unsupported; falling back to the default of ${FLY_DEFAULT_KILL_TIMEOUT_S}s.`,
    };
  }
  if (value < REQUIRED_KILL_TIMEOUT_S) {
    return {
      seconds: value,
      warning: `KILL_TIMEOUT_S=${value} is below the ${REQUIRED_KILL_TIMEOUT_S}s needed for a full match (SRS §11).`,
    };
  }
  return { seconds: value };
}
