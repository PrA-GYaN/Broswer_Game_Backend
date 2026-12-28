/**
 * Sessions and sign-in with Better Auth (AUTH-01, AUTH-02, S5-T11, S5-T12, ADR-008),
 * served under /api/auth.
 *
 * - Guests: POST /api/auth/sign-in/anonymous. The `set-auth-token` response header
 *   is the session token; the website sends it as `Authorization: Bearer`. The
 *   website and this server are on different sites, where browsers block cookies.
 * - Google and GitHub: a redirect flow that does need cookies. BETTER_AUTH_URL is
 *   therefore the website's address, and the website forwards /api/* to this server.
 * - Changing the name: POST /api/auth/update-user { name }.
 */
import type { GameServerEnv } from "@arena/config/env";
import { schema, type Database } from "@arena/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { anonymous, bearer } from "better-auth/plugins";
import type { Logger } from "../logger.js";
import { checkDisplayName, guestName, nameFromProvider } from "./displayName.js";

export type AuthEnv = Pick<
  GameServerEnv,
  "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL" | "ALLOWED_ORIGINS" | "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET" | "GITHUB_CLIENT_ID" | "GITHUB_CLIENT_SECRET"
>;

export type Auth = ReturnType<typeof createAuth>;

export function createAuth(env: AuthEnv, db: Database, log: Logger) {
  const { user, session, account, verification } = schema;
  return betterAuth({
    appName: "Project Arena",
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: env.ALLOWED_ORIGINS,
    database: drizzleAdapter(db, { provider: "pg", schema: { user, session, account, verification }, transaction: true }),
    socialProviders: {
      ...(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } } : {}),
      ...(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET ? { github: { clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET } } : {}),
    },
    plugins: [anonymous({ generateName: guestName }), bearer({ requireSignature: true })],
    account: { encryptOAuthTokens: true },
    databaseHooks: {
      user: {
        create: { before: async (data) => ({ data: { ...data, name: nameFromProvider(data.name) } }) },
        update: {
          before: async (data) => {
            if (data.name === undefined) return;
            const checked = checkDisplayName(data.name);
            if (!checked.ok) throw new APIError("BAD_REQUEST", { code: "INVALID_DISPLAY_NAME", message: checked.problem });
            return { data: { ...data, name: checked.name } };
          },
        },
      },
      // We don't keep a record of players' devices and addresses.
      session: { create: { before: async (data) => ({ data: { ...data, ipAddress: null, userAgent: null } }) } },
    },
    // The two checks are on by default, except when NODE_ENV is "test": said here so that tests see what players get.
    advanced: { ipAddress: { disableIpTracking: true }, disableOriginCheck: false, disableCSRFCheck: false },
    // The HTTP gate limits every request through Redis, so the limits hold for all processes together.
    rateLimit: { enabled: false },
    telemetry: { enabled: false },
    logger: {
      level: "warn",
      log: (level, message, ...details) => log[level === "error" ? "error" : level === "warn" ? "warn" : "info"]({ component: "auth", err: details.find((d) => d instanceof Error) }, message),
    },
  });
}
