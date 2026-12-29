/** Migrations, constraints and moderation queries on a real Postgres (S5-T10, S5-T16, S5-T17). */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activeBan, banUser, createDatabase, createPool, findUsers, ping, recordKick, recordKickOutcome, countPendingMigrations, runMigrations, schema, unbanUser, type Database } from "../src/index.js";
import { startTestPostgres, type TestService } from "../src/testing.js";

let postgres: TestService;
let pool: pg.Pool;
let db: Database;

beforeAll(async () => {
  postgres = await startTestPostgres();
  // Two deploys at once: one applies everything, the other waits and finds nothing to do (R95-01-00).
  const applied = await Promise.all([runMigrations(postgres.url), runMigrations(postgres.url)]);
  expect(applied.sort()).toEqual([0, 2]);
  pool = createPool(postgres.url);
  db = createDatabase(pool);
}, 180_000);
afterAll(async () => {
  await pool?.end();
  await postgres?.stop();
});

let users = 0;
async function newUser(name = "Nova"): Promise<string> {
  const id = `u${++users}`;
  await db.insert(schema.user).values({ id, name, email: `${id}@guest.invalid` });
  return id;
}
const auditOf = async (target: string) => (await db.select().from(schema.adminAuditLog)).filter((entry) => entry.target === target);

describe("migrations", () => {
  it("run again without a change", async () => {
    expect(await ping(pool)).toBe(true);
    expect(await runMigrations(postgres.url)).toBe(0);
  });

  it("create every table with row-level security on, so Supabase's web API can't read it", async () => {
    const { rows } = await pool.query("SELECT relname, relrowsecurity FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace ORDER BY relname");
    expect(rows.map((r) => r.relname)).toEqual(["account", "admin_audit_log", "bans", "guest_links", "match_players", "matches", "player_ratings", "session", "user", "verification"]);
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });

  it("have the indexes the queries of SRS §9 need", async () => {
    const { rows } = await pool.query("SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'");
    const all = rows.map((r) => r.indexdef).join("\n");
    expect(all).toMatch(/match_players USING btree \(user_id, match_id DESC.*WHERE \(user_id IS NOT NULL\)/);
    expect(all).toMatch(/player_ratings USING btree \(mode, ordinal DESC/);
    expect(all).toMatch(/bans USING btree \(user_id\)/);
  });
});

describe("pending migrations", () => {
  it("are counted, so that a server can refuse to start without them (R30-28-00)", async () => {
    const fresh = await startTestPostgres();
    try {
      const all = await countPendingMigrations(fresh.url);
      expect(all).toBeGreaterThan(0);
      expect(await runMigrations(fresh.url)).toBe(all);
      expect(await countPendingMigrations(fresh.url)).toBe(0);
    } finally {
      await fresh.stop();
    }
  });

  it("can't be counted when the database doesn't answer", async () => {
    await expect(countPendingMigrations("postgres://nobody@127.0.0.1:1/none")).rejects.toThrow();
  });
});

describe("deleting a user", () => {
  it("takes their sessions along, but is refused while they have a ban", async () => {
    const [plain, banned] = [await newUser(), await newUser()];
    await db.insert(schema.session).values({ id: "s1", token: "t1", userId: plain, expiresAt: new Date(Date.now() + 1000) });
    await banUser(db, { userId: banned, reason: "x", operator: "op" });
    const remove = (id: string) => pool.query('DELETE FROM "user" WHERE id = $1', [id]);
    await remove(plain);
    expect(await db.select().from(schema.session)).toEqual([]);
    await expect(remove(banned)).rejects.toThrow(/foreign key/);
  });
});

describe("bans", () => {
  it("start, are found, can't be doubled and are lifted, each with one audit entry", async () => {
    const userId = await newUser();
    expect(await activeBan(db, userId)).toBeUndefined();
    const by = { userId, operator: "op" };
    expect(await Promise.all([banUser(db, { ...by, reason: "aimbot" }), banUser(db, { ...by, reason: "aimbot" })]).then((r) => r.sort())).toEqual(["already_banned", "banned"]);
    expect(await activeBan(db, userId)).toEqual({ reason: "aimbot", expiresAt: null });
    expect(await unbanUser(db, { ...by, reason: "mistake" })).toBe("unbanned");
    expect(await activeBan(db, userId)).toBeUndefined();
    expect(await unbanUser(db, { ...by, reason: "mistake" })).toBe("not_banned");
    expect(await auditOf(userId)).toMatchObject([
      { actor: "op", action: "ban", details: { reason: "aimbot", expiresAt: null }, createdAt: expect.any(Date) },
      { actor: "op", action: "unban", details: { reason: "mistake" }, createdAt: expect.any(Date) },
    ]);
  });

  it("end by themselves", async () => {
    const userId = await newUser();
    await banUser(db, { userId, reason: "x", operator: "op", expiresAt: new Date(Date.now() - 1000) });
    expect(await activeBan(db, userId)).toBeUndefined();
  });

  it("report an unknown user and log nothing", async () => {
    expect(await banUser(db, { userId: "nobody", reason: "x", operator: "op" })).toBe("unknown_user");
    expect(await unbanUser(db, { userId: "nobody", reason: "x", operator: "op" })).toBe("unknown_user");
    expect(await auditOf("nobody")).toEqual([]);
  });
});

describe("the rest of the admin queries", () => {
  it("logs a kick first and its outcome later", async () => {
    const entry = await recordKick(db, { userId: "u-kick", reason: "abuse", operator: "op" });
    await recordKickOutcome(db, entry, { outcome: "kicked", rooms: ["r1"] });
    expect(await auditOf("u-kick")).toMatchObject([{ action: "kick", details: { reason: "abuse", outcome: "kicked", rooms: ["r1"] } }]);
  });

  it("finds a user by id, and everyone with a name", async () => {
    const [a, b] = [await newUser("Twin"), await newUser("twin")];
    expect((await findUsers(db, a)).map((u) => u.id)).toEqual([a]);
    expect((await findUsers(db, "TWIN")).map((u) => u.id).sort()).toEqual([a, b].sort());
    expect(await findUsers(db, "nobody")).toEqual([]);
  });

  it("gives up on a query that takes too long, instead of hanging", async () => {
    const impatient = createPool(postgres.url, { queryTimeoutMs: 100 });
    await expect(impatient.query("SELECT pg_sleep(2)")).rejects.toThrow(/timeout/i);
    await impatient.end();
  });
});
