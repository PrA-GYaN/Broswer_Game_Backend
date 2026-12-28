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

/** apps/game-server (SRS §16). */
export const gameServerEnvSchema = z.object({
  NODE_ENV: nodeEnv,
  PORT: z.coerce.number().int().positive().default(2567),
  REDIS_URL: requiredUrl(["redis:", "rediss:"]),
  DATABASE_URL: requiredUrl(["postgres:", "postgresql:"]),
  // Optional until auth lands (Sprint 4 / M4).
  GAME_TOKEN_PUBLIC_KEYS: optionalString(),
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
