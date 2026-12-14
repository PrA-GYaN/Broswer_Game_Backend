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
const requiredUrl = (protocols: readonly string[]) =>
  requiredString().pipe(
    z.string().refine((v) => {
      try {
        return protocols.includes(new URL(v).protocol);
      } catch {
        return false;
      }
    }, `must be a URL using ${protocols.join(" or ")}`),
  );

const nodeEnv = z.enum(["development", "test", "production"]).default("development");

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
  SENTRY_DSN: optionalString(),
  /** Mirror of fly.toml `kill_timeout`, so the process knows its drain budget (R85-04). */
  KILL_TIMEOUT_S: optionalString(),
  // Injected by Fly.io at runtime.
  FLY_MACHINE_ID: optionalString(),
  FLY_REGION: optionalString(),
  FLY_APP_NAME: optionalString(),
});
export type GameServerEnv = z.infer<typeof gameServerEnvSchema>;

/** apps/web server side (SRS §16). Auth/token variables become required in later sprints. */
export const webServerEnvSchema = z.object({
  NODE_ENV: nodeEnv,
  DATABASE_URL: optionalString(),
  REDIS_URL: optionalString(),
  BETTER_AUTH_SECRET: optionalString(),
  GOOGLE_CLIENT_ID: optionalString(),
  GOOGLE_CLIENT_SECRET: optionalString(),
  GITHUB_CLIENT_ID: optionalString(),
  GITHUB_CLIENT_SECRET: optionalString(),
  GAME_TOKEN_PRIVATE_KEY: optionalString(),
  GAME_TOKEN_KID: optionalString(),
  SENTRY_DSN: optionalString(),
});
export type WebServerEnv = z.infer<typeof webServerEnvSchema>;

/**
 * Variables a deployed web build cannot work without. Checked at build time on
 * Vercel (VERCEL_ENV set) or when REQUIRE_DEPLOY_ENV=1, so a missing secret
 * fails the deployment instead of shipping a broken site (R85-03).
 */
export const webDeployEnvSchema = z.object({
  NEXT_PUBLIC_GAME_SERVER_URL: requiredUrl(["wss:"]),
  NEXT_PUBLIC_POSTHOG_KEY: optionalString(),
});
export type WebDeployEnv = z.infer<typeof webDeployEnvSchema>;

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
