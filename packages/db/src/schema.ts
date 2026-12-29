/**
 * The database schema (SRS §9, S5-T10). After a change here run
 * `pnpm --filter @arena/db db:generate` and commit the migration it writes.
 *
 * user, session, account and verification belong to Better Auth, which reads
 * and writes them by the property names used here. The rest is ours.
 *
 * Every table has row-level security on and no policy. Supabase publishes the
 * public schema through its own web API, and this keeps that API from reading
 * sessions and accounts. The game server isn't affected: it owns the tables.
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, doublePrecision, index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

const time = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => time("created_at").notNull().defaultNow();
const updatedAt = () => time("updated_at").notNull().defaultNow();

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  /** The display name. */
  name: text("name").notNull(),
  /**
   * Names an account in the address of its profile. Always lower case, so it is unique
   * whatever case people type. Null for guests, and for an account made before Sprint 6
   * until assignMissingUsernames has run.
   */
  username: text("username").unique(),
  /** A made-up address for guests. */
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  isAnonymous: boolean("is_anonymous").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}).enableRLS();

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    expiresAt: time("expires_at").notNull(),
    /** Better Auth expects these two. They stay empty: we don't record where players connect from. */
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("session_user_id_idx").on(t.userId), index("session_expires_at_idx").on(t.expiresAt)],
).enableRLS();

/** A Google or GitHub account linked to a user. */
export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: time("access_token_expires_at"),
    refreshTokenExpiresAt: time("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("account_user_id_idx").on(t.userId), unique("account_provider_account_uq").on(t.providerId, t.accountId)],
).enableRLS();

/** Short-lived values of a sign-in in progress (the OAuth state). */
export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: time("expires_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
).enableRLS();

/** A ban counts while expires_at is null or in the future. Lifting one sets expires_at, so the history stays. */
export const bans = pgTable(
  "bans",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    reason: text("reason").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    expiresAt: time("expires_at"),
  },
  (t) => [index("bans_user_id_idx").on(t.userId)],
).enableRLS();

/**
 * Guests who became an account. The guest's row in "user" is deleted, so there is no
 * foreign key to it: a match they were still playing arrives under the guest's id and
 * is recorded for the account.
 */
export const guestLinks = pgTable(
  "guest_links",
  {
    guestId: text("guest_id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [index("guest_links_user_id_idx").on(t.userId)],
).enableRLS();

/** Every ban, unban, kick and leaderboard rebuild. `target` is a user id, without a foreign key: the log outlives the user. */
export const adminAuditLog = pgTable(
  "admin_audit_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    /** The operator. */
    actor: text("actor").notNull(),
    action: text("action", { enum: ["ban", "unban", "kick", "lb:rebuild"] }).notNull(),
    target: text("target").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("admin_audit_log_target_idx").on(t.target, t.createdAt), index("admin_audit_log_created_at_idx").on(t.createdAt)],
).enableRLS();

// --- Results: written by results.ts and guests.ts. ----------------------------

export const matches = pgTable("matches", {
  /** UUIDv7, so ids sort by time. */
  id: uuid("id").primaryKey(),
  region: text("region").notNull(),
  mode: text("mode").notNull(),
  map: text("map").notNull(),
  seed: integer("seed").notNull(),
  startedAt: time("started_at").notNull(),
  endedAt: time("ended_at").notNull(),
  durationMs: integer("duration_ms").notNull(),
  /** game-core's MatchEndReason. */
  endReason: text("end_reason").notNull(),
  humanCount: smallint("human_count").notNull(),
  botCount: smallint("bot_count").notNull(),
  serverVersion: text("server_version"),
}).enableRLS();

export const matchPlayers = pgTable(
  "match_players",
  {
    matchId: uuid("match_id")
      .notNull()
      .references(() => matches.id, { onDelete: "cascade" }),
    slot: smallint("slot").notNull(),
    /**
     * Null for a bot, and for a human who no longer has a user (see results.ts), who
     * has no bot_name either. RESTRICT: deleting a user must never silently delete their results (SRS §9.1).
     */
    userId: text("user_id").references(() => user.id, { onDelete: "restrict" }),
    /** With its [BOT] label. Null for a human. */
    botName: text("bot_name"),
    /** protocol's Weapon. The default is right for every match before there were guns, and for the server version that knows none. */
    weapon: text("weapon").notNull().default("laser"),
    placement: smallint("placement").notNull(),
    score: integer("score").notNull(),
    eliminations: integer("eliminations").notNull(),
    deaths: smallint("deaths").notNull(),
    damageDealt: integer("damage_dealt").notNull(),
    /** Rating ordinals. Both null when the match didn't change the player's rating. */
    ratingBefore: doublePrecision("rating_before"),
    ratingAfter: doublePrecision("rating_after"),
  },
  (t) => [
    primaryKey({ columns: [t.matchId, t.slot] }),
    unique("match_players_match_user_uq").on(t.matchId, t.userId),
    index("match_players_history_idx").on(t.userId, t.matchId.desc()).where(sql`${t.userId} IS NOT NULL`),
  ],
).enableRLS();

export const playerRatings = pgTable(
  "player_ratings",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    mode: text("mode").notNull(),
    mu: doublePrecision("mu").notNull(),
    sigma: doublePrecision("sigma").notNull(),
    ordinal: doublePrecision("ordinal").notNull(),
    gamesPlayed: integer("games_played").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.mode] }), index("player_ratings_leaderboard_idx").on(t.mode, t.ordinal.desc())],
).enableRLS();
