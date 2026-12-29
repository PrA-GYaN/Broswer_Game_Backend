/** Recording matches, upgrading and cleaning up guests, and the queries of the read APIs, on a real Postgres (Sprint 6). */
import { eq, sql } from "drizzle-orm";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  activeBan,
  assignMissingUsernames,
  banUser,
  createDatabase,
  createPool,
  deleteUnusedGuests,
  findAccount,
  findMatch,
  matchHistory,
  newUsername,
  playerProfile,
  recordMatch,
  runMigrations,
  schema,
  unbanUser,
  upgradeGuest,
  type Database,
  type MatchResult,
  type RatingSystem,
  type ResultPlayer,
} from "../src/index.js";
import { startTestPostgres, type TestService } from "../src/testing.js";

let postgres: TestService;
let pool: pg.Pool;
let db: Database;

beforeAll(async () => {
  postgres = await startTestPostgres();
  await runMigrations(postgres.url);
  pool = createPool(postgres.url);
  db = createDatabase(pool);
}, 180_000);
afterAll(async () => {
  await pool?.end();
  await postgres?.stop();
});

/** Easy to follow: the winner gains 10 and everyone else loses 1. */
const system: RatingSystem = {
  initial: { mu: 25, sigma: 8, ordinal: 1 },
  rate: (players) => players.map(({ skill, placement }) => (placement === 1 ? { mu: skill.mu + 10, sigma: 8, ordinal: skill.mu + 10 - 24 } : { mu: skill.mu - 1, sigma: 8, ordinal: skill.mu - 1 - 24 })),
};

let users = 0;
async function newUser({ guest = false, ...more }: { guest?: boolean } & Partial<typeof schema.user.$inferInsert> = {}): Promise<string> {
  const id = `r${String(++users).padStart(3, "0")}`;
  await db.insert(schema.user).values({ id, name: `Name ${id}`, email: `${id}@guest.invalid`, isAnonymous: guest, ...(guest ? {} : { username: `name-${id}` }), ...more });
  return id;
}
let ids = 0;
/** Ids sort in the order of the calls, as the real ones do. */
const nextId = () => `01980a3c-5e1f-7a2b-8c3d-${(++ids).toString(16).padStart(12, "0")}`;
const human = (userId: string, placement: number, more: Partial<ResultPlayer> = {}): ResultPlayer => ({ userId, botName: null, weapon: "laser", placement, score: 100, eliminations: 1, deaths: 1, damageDealt: 50, ...more });
const bot = (placement: number): ResultPlayer => ({ ...human("", placement), userId: null, botName: "[BOT] Rook" });
const match = (...players: ResultPlayer[]): MatchResult => ({
  id: nextId(),
  region: "test",
  mode: "ffa",
  map: "arena-01",
  seed: -5,
  startedAt: new Date("2026-12-28T10:00:00.123Z"),
  endedAt: new Date("2026-12-28T10:03:00.123Z"),
  durationMs: 180_000,
  endReason: "time",
  serverVersion: null,
  players,
});
const record = (result: MatchResult) => recordMatch(db, result, system);
const seatsOf = (id: string) => db.select().from(schema.matchPlayers).where(eq(schema.matchPlayers.matchId, id)).orderBy(schema.matchPlayers.slot);
const ratingsOf = (userId: string) => db.select().from(schema.playerRatings).where(eq(schema.playerRatings.userId, userId));
const removeUser = (id: string) => db.delete(schema.user).where(eq(schema.user.id, id));

describe("recording a match (R80-01-00)", () => {
  it("twice, and by several writers at once, gives one match and changes ratings once", async () => {
    const [a, b] = [await newUser(), await newUser({ guest: true })];
    const result = match(human(a, 1), bot(2), human(b, 3));
    const outcomes = await Promise.all([record(result), record(result), record(result)]);
    expect(outcomes.sort()).toEqual([false, false, true]);
    expect(await record(result)).toBe(false);
    expect(await seatsOf(result.id)).toMatchObject([
      { slot: 0, userId: a, botName: null, placement: 1, ratingBefore: 1, ratingAfter: 11 },
      { slot: 1, userId: null, botName: "[BOT] Rook", ratingBefore: null, ratingAfter: null },
      { slot: 2, userId: b, placement: 3, ratingBefore: 1, ratingAfter: 0 },
    ]);
    expect(await ratingsOf(a)).toMatchObject([{ mu: 35, ordinal: 11, gamesPlayed: 1 }]);
    expect(await ratingsOf(b)).toMatchObject([{ mu: 24, ordinal: 0, gamesPlayed: 1 }]);
    const [row] = await db.select().from(schema.matches).where(eq(schema.matches.id, result.id));
    expect(row).toMatchObject({ humanCount: 2, botCount: 1, seed: -5, startedAt: result.startedAt, endedAt: result.endedAt });
  });

  it("keeps every player's weapon, and gives the laser to one that the version before guns records (R80-12-00)", async () => {
    const a = await newUser();
    const result = match(human(a, 1, { weapon: "sniper" }), { ...bot(2), weapon: "smg" });
    await record(result);
    expect((await seatsOf(result.id)).map((s) => s.weapon)).toEqual(["sniper", "smg"]);
    expect((await findMatch(db, result.id))!.seats.map((s) => s.weapon)).toEqual(["sniper", "smg"]);
    // Its INSERT names no weapon. It still runs while the migration has already been applied.
    await db.execute(sql`INSERT INTO match_players (match_id, slot, bot_name, placement, score, eliminations, deaths, damage_dealt) VALUES (${result.id}, 2, '[BOT] Old', 3, 0, 0, 1, 0)`);
    expect((await seatsOf(result.id))[2]).toMatchObject({ botName: "[BOT] Old", weapon: "laser" });
  });

  it("with one human leaves ratings alone (R80-02-00), and bots never get one (R80-03-00)", async () => {
    const a = await newUser();
    const result = match(human(a, 1), bot(2), bot(3));
    expect(await record(result)).toBe(true);
    expect(await ratingsOf(a)).toEqual([]);
    expect((await seatsOf(result.id)).every((s) => s.ratingBefore === null && s.ratingAfter === null)).toBe(true);
  });

  it("loses no rating change when the same players' matches are written at once", async () => {
    const [a, b] = [await newUser(), await newUser()];
    await Promise.all(Array.from({ length: 8 }, (_, i) => record(match(...(i % 2 ? [human(a, 1), human(b, 2)] : [human(b, 2), human(a, 1)])))));
    expect(await ratingsOf(a)).toMatchObject([{ mu: 25 + 80, gamesPlayed: 8 }]);
    expect(await ratingsOf(b)).toMatchObject([{ mu: 25 - 8, gamesPlayed: 8 }]);
  });

  it("changes nothing at all when it fails halfway", async () => {
    const [a, b] = [await newUser(), await newUser()];
    const result = match(human(a, 1), human(b, 2, { score: 2 ** 40 })); // doesn't fit the column
    await expect(record(result)).rejects.toThrow();
    expect(await findMatch(db, result.id)).toBeUndefined();
    expect(await ratingsOf(a)).toEqual([]);
  });

  it("still records everyone else when a player's user is gone", async () => {
    const [a, gone] = [await newUser(), await newUser({ guest: true })];
    await removeUser(gone);
    const result = match(human(gone, 1), human(a, 2));
    expect(await record(result)).toBe(true);
    expect(await seatsOf(result.id)).toMatchObject([{ userId: null, botName: null, ratingAfter: null }, { userId: a, ratingAfter: 0 }]);
  });
});

describe("a guest who signs in (AUTH-07)", () => {
  it("keeps matches and ratings, and can then be deleted (R80-07-00)", async () => {
    const [guest, account, other] = [await newUser({ guest: true }), await newUser(), await newUser()];
    const played = [match(human(guest, 1), human(other, 2)), match(human(guest, 1), bot(2))];
    for (const m of played) await record(m);
    await record({ ...match(human(guest, 1), human(other, 2)), mode: "duel" });
    await record({ ...match(human(account, 2), human(other, 1)), mode: "duel" });
    const own = await ratingsOf(account);
    expect((await upgradeGuest(db, guest, account)).length).toBe(3);
    expect((await matchHistory(db, account, { limit: 10 }))!.length).toBe(4);
    const ratings = await ratingsOf(account);
    expect(ratings.find((r) => r.mode === "ffa")).toMatchObject({ ordinal: 11, gamesPlayed: 1 });
    expect(ratings.find((r) => r.mode === "duel")).toEqual(own[0]);
    expect(await ratingsOf(guest)).toEqual([]);
    expect(await upgradeGuest(db, guest, account)).toEqual([]); // again: nothing is left to move
    await removeUser(guest);
    expect((await seatsOf(played[0]!.id))[0]!.userId).toBe(account);
  });

  it("gets the match they were still playing recorded for the account (R85-03-00)", async () => {
    const [guest, account, other] = [await newUser({ guest: true }), await newUser(), await newUser()];
    const running = match(human(guest, 1), human(other, 2));
    await upgradeGuest(db, guest, account);
    await removeUser(guest);
    await record(running);
    expect((await seatsOf(running.id))[0]).toMatchObject({ userId: account, ratingAfter: 11 });
  });

  it.each(["before", "after"])("who played against their own account keeps the account's result, signing in %s the match is recorded (R85-02-00)", async (when) => {
    const [guest, account] = [await newUser({ guest: true }), await newUser()];
    const both = match(human(guest, 1), human(account, 2));
    if (when === "after") await record(both);
    await upgradeGuest(db, guest, account);
    if (when === "before") await record(both);
    expect(await seatsOf(both.id)).toMatchObject([{ userId: null, botName: null, placement: 1 }, { userId: account, placement: 2 }]);
    await removeUser(guest);
  });

  it("never loses a match that is recorded at the same moment", async () => {
    for (let i = 0; i < 10; i++) {
      const [guest, account, other] = [await newUser({ guest: true }), await newUser(), await newUser()];
      const result = match(human(guest, 1), human(other, 2));
      await Promise.all(i % 2 ? [record(result), upgradeGuest(db, guest, account)] : [upgradeGuest(db, guest, account), record(result)]);
      expect((await seatsOf(result.id))[0]!.userId).toBe(account);
      expect((await ratingsOf(account)).length).toBe(1);
      await removeUser(guest);
    }
  });

  it("takes a ban along, which an operator can lift there (R80-08-00)", async () => {
    const [guest, account] = [await newUser({ guest: true }), await newUser()];
    await banUser(db, { userId: guest, reason: "aimbot", operator: "op" });
    await upgradeGuest(db, guest, account);
    expect(await activeBan(db, account)).toEqual({ reason: "aimbot", expiresAt: null });
    const audit = await db.select().from(schema.adminAuditLog).where(eq(schema.adminAuditLog.target, account));
    expect(audit).toMatchObject([{ actor: "system", action: "ban", details: { reason: "aimbot", carriedOverFromGuest: guest } }]);
    expect(await unbanUser(db, { userId: account, reason: "appeal", operator: "op" })).toBe("unbanned");
    await removeUser(guest);
  });

  it("loses nothing when it fails (R80-09-00)", async () => {
    const [guest, account, other] = [await newUser({ guest: true }), await newUser(), await newUser()];
    const result = match(human(guest, 1), human(other, 2));
    await record(result);
    await pool.query("ALTER TABLE guest_links RENAME TO guest_links_gone"); // the last step fails
    try {
      await expect(upgradeGuest(db, guest, account)).rejects.toThrow();
    } finally {
      await pool.query("ALTER TABLE guest_links_gone RENAME TO guest_links");
    }
    expect((await seatsOf(result.id))[0]!.userId).toBe(guest);
    expect((await ratingsOf(guest)).length).toBe(1);
    expect(await ratingsOf(account)).toEqual([]);
    await expect(upgradeGuest(db, guest, "nobody")).rejects.toThrow(/account/);
    await expect(upgradeGuest(db, account, other)).rejects.toThrow(/not a guest/);
  });
});

describe("guests nobody needs (R80-10-00)", () => {
  const old = { guest: true, createdAt: new Date(Date.now() - 31 * 86_400_000) };
  const signedInUntil = (userId: string, hours: number) => db.insert(schema.session).values({ id: `s-${userId}`, token: `t-${userId}`, userId, expiresAt: new Date(Date.now() + hours * 3_600_000) });

  it("are deleted after 30 days, but nobody else is", async () => {
    const [unused, expired, recent, played, banned, active, justLeft, account] = [
      await newUser(old),
      await newUser(old),
      await newUser({ guest: true, createdAt: new Date(Date.now() - 29 * 86_400_000) }),
      await newUser(old),
      await newUser(old),
      await newUser(old),
      await newUser(old),
      await newUser({ createdAt: old.createdAt }),
    ];
    await record(match(human(played, 1), bot(2)));
    await banUser(db, { userId: banned, reason: "x", operator: "op" });
    await signedInUntil(expired, -48);
    await signedInUntil(active, 24);
    await signedInUntil(justLeft, -1);
    expect(await deleteUnusedGuests(db)).toEqual({ deleted: 2, failed: [] });
    const left = new Set((await db.select({ id: schema.user.id }).from(schema.user)).map((u) => u.id));
    expect([unused, expired].filter((id) => left.has(id))).toEqual([]);
    expect([recent, played, banned, active, justLeft, account].every((id) => left.has(id))).toBe(true);
    await expect(removeUser(played)).rejects.toThrow();
  });

  it("don't stop the others when one can't be deleted", async () => {
    const [stuck, unused] = [await newUser(old), await newUser(old)];
    await pool.query(`CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END $$`);
    await pool.query(`CREATE TRIGGER refuse BEFORE DELETE ON "user" FOR EACH ROW WHEN (OLD.id = '${stuck}') EXECUTE FUNCTION refuse()`);
    const result = await deleteUnusedGuests(db);
    await pool.query('DROP TRIGGER refuse ON "user"; DROP FUNCTION refuse()');
    expect(result).toMatchObject({ deleted: 1, failed: [{ userId: stuck }] });
    expect(await db.select().from(schema.user).where(eq(schema.user.id, unused))).toEqual([]);
  });
});

describe("usernames (R30-21-00)", () => {
  it("come from the display name, are unique, and are found whatever the case", async () => {
    expect(newUsername("Nova  Prime_X")).toMatch(/^nova-prime-x-\d{6}$/);
    expect(newUsername("__-")).toMatch(/^player-\d{6}$/);
    const a = await newUser({ username: "nova-123456" });
    await expect(newUser({ username: "nova-123456" })).rejects.toThrow();
    expect((await findAccount(db, "NOVA-123456"))?.userId).toBe(a);
  });

  it("are given to accounts that have none, but not to guests (R85-14-00)", async () => {
    const [account, guest] = [await newUser({ username: null }), await newUser({ guest: true })];
    expect(await assignMissingUsernames(db)).toBe(1);
    expect(await assignMissingUsernames(db)).toBe(0);
    const nameOf = async (id: string) => (await db.select().from(schema.user).where(eq(schema.user.id, id)))[0]!.username;
    expect(await nameOf(account)).toMatch(/^name-r\d+-\d{6}$/);
    expect(await nameOf(guest)).toBeNull();
  });
});

describe("the queries of the read APIs", () => {
  it("add up a player's stats", async () => {
    const [a, b] = [await newUser(), await newUser()];
    expect(await playerProfile(db, a)).toEqual({ stats: { matches: 0, wins: 0, eliminations: 0, deaths: 0, damageDealt: 0, averagePlacement: null }, ratings: [] });
    await record(match(human(a, 1, { eliminations: 3, deaths: 0, damageDealt: 300 }), human(b, 2)));
    await record(match(bot(1), bot(2), bot(3), human(a, 4, { eliminations: 1, damageDealt: 25 })));
    expect(await playerProfile(db, a)).toEqual({
      stats: { matches: 2, wins: 1, eliminations: 4, deaths: 1, damageDealt: 325, averagePlacement: 2.5 },
      ratings: [{ mode: "ffa", rating: 11, matches: 1 }],
    });
  });

  it("page through the history newest first, without gaps or repeats, also when new matches arrive (R80-13-00)", async () => {
    const [a, guest] = [await newUser(), await newUser({ guest: true })];
    const played: string[] = [];
    const play = async () => {
      const m = match(human(guest, 1), human(a, 2));
      await record(m);
      played.unshift(m.id);
    };
    for (let i = 0; i < 7; i++) await play();
    const expected = [...played];
    const seen: string[] = [];
    for (let before: string | undefined; ; before = seen.at(-1)) {
      const page = (await matchHistory(db, a, { limit: 3, before }))!;
      if (page.length === 0) break;
      seen.push(...page.map((m) => m.id));
      await play();
    }
    expect(seen).toEqual(expected);
    const foreign = match(human(guest, 1));
    await record(foreign);
    expect(await matchHistory(db, a, { limit: 3, before: foreign.id })).toBeUndefined();
    const [latest] = (await matchHistory(db, a, { limit: 1 }))!;
    expect(latest!.seats.map((s) => s.account?.name ?? null)).toEqual([null, `Name ${a}`]);
  });
});
