/**
 * Sessions and sign-in with Better Auth (AUTH-01, AUTH-02, S5-T11, S5-T12, ADR-008),
 * served under /api/auth.
 *
 * - Guests: POST /api/auth/sign-in/anonymous. The `set-auth-token` response header
 *   is the session token; the website sends it as `Authorization: Bearer`. The
 *   website and this server are on different sites, where browsers block cookies.
 * - Google and GitHub: a redirect flow that does need cookies. BETTER_AUTH_URL is
 *   therefore the website's address, and the website forwards /api/* to this server.
 * - A guest who signs in that way becomes another user. Better Auth awaits onLinkAccount
 *   and then deletes the guest, so everything they have is moved in there. If it throws,
 *   the guest stays. A deletion that fails is only logged (ADR-008).
 * - Changing the name: POST /api/auth/update-user { name }.
 */
import type { GameServerEnv } from "@arena/config/env";
import { newUsername, schema, upgradeGuest, type Database } from "@arena/db";
import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, addOAuthServerContext, createAuthMiddleware } from "better-auth/api";
import { anonymous, bearer } from "better-auth/plugins";
import type { Logger } from "../logger.js";
import { checkDisplayName, guestName, nameFromProvider } from "./displayName.js";

export type AuthEnv = Pick<
  GameServerEnv,
  "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL" | "ALLOWED_ORIGINS" | "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET" | "GITHUB_CLIENT_ID" | "GITHUB_CLIENT_SECRET"
>;

export type Auth = ReturnType<typeof createAuth>;

/** Called when a guest has become an account and their matches have been moved to it. */
export type GuestUpgraded = (accountId: string, matchIds: readonly string[]) => void;

export function createAuth(env: AuthEnv, db: Database, log: Logger, guestUpgraded: GuestUpgraded) {
  const { user, session, account, verification } = schema;
  let userOf: UserOf = async () => undefined;
  const auth = betterAuth({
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
    // Only the server sets it, and get-session returns it. Guests have none.
    user: { additionalFields: { username: { type: "string", required: false, input: false } } },
    plugins: [
      bearer({ requireSignature: true }),
      anonymous({
        generateName: guestName,
        onLinkAccount: async ({ anonymousUser: { user: guest }, newUser: { user: account } }) => {
          if (account.id === guest.id || (account as { isAnonymous?: boolean | null }).isAnonymous) return; // Better Auth keeps the guest too
          const moved = await upgradeGuest(db, guest.id, account.id);
          log.info({ component: "auth", guestId: guest.id, userId: account.id, matches: moved.length }, "guest became an account");
          guestUpgraded(account.id, moved);
        },
      }),
      guestBehindBearer((headers) => userOf(headers)),
    ],
    account: { encryptOAuthTokens: true },
    databaseHooks: {
      user: {
        create: {
          before: async (data) => {
            const name = nameFromProvider(data.name);
            return { data: { ...data, name, ...((data as { isAnonymous?: boolean }).isAnonymous ? {} : { username: newUsername(name) }) } };
          },
        },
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
  userOf = async (headers) => (await auth.api.getSession({ headers }))?.user;
  return auth;
}

type UserOf = (headers: Headers) => Promise<{ id: string; isAnonymous?: boolean | null | undefined } | undefined>;

/**
 * When a sign-in with Google or GitHub starts, `anonymous` notes which guest asked for
 * it, but only looks for them in the cookies. Our guests send a bearer token, which
 * `bearer` turns into a cookie too late for that (Better Auth 1.7.32). So this notes the
 * guest behind a bearer token in the same way, in the state that only the server can write.
 */
function guestBehindBearer(userOf: UserOf): BetterAuthPlugin {
  return {
    id: "guest-behind-bearer",
    hooks: {
      before: [
        {
          matcher: ({ path, headers }) => path === "/sign-in/social" && Boolean(headers?.get("authorization")),
          handler: createAuthMiddleware(async ({ headers }) => {
            const user = await userOf(headers!);
            if (user?.isAnonymous) await addOAuthServerContext({ anonymousUserId: user.id });
          }),
        },
      ],
    },
  };
}
