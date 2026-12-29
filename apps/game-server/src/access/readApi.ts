/**
 * Profiles, match history, match summaries, leaderboards and live stats (API-01 to
 * API-06). Open to everyone. User ids stay here: clients know accounts by their
 * username, and guests not at all.
 */
import { accountNames, findAccount, findMatch, matchHistory, playerProfile, type AccountName, type Database, type MatchSeat, type RecordedMatch } from "@arena/db";
import {
  GUEST_NAME,
  leaderboardQuerySchema,
  matchHistoryQuerySchema,
  matchIdSchema,
  usernameSchema,
  type LeaderboardResponse,
  type MatchDetail,
  type MatchHistoryResponse,
  type ProfileResponse,
  type Weapon,
} from "@pragyan0000/arena-protocol";
import type { Application, Request, Response } from "express";
import type { Redis } from "ioredis";
import type { z } from "zod";
import { readLeaderboard } from "../results/leaderboards.js";
import type { LiveStats } from "../stats/liveStats.js";
import { answer, fail, send } from "./respond.js";

export interface ReadServices {
  readonly db: Database;
  readonly redis: Redis;
  readonly stats: Pick<LiveStats, "total">;
}

export function registerReadApi(app: Application, { db, redis, stats }: ReadServices): void {
  app.get("/api/leaderboard", answer(async (req, res) => {
    const query = parse(res, leaderboardQuerySchema, req.query);
    if (!query) return;
    const { total, entries } = await readLeaderboard(redis, query);
    const names = await accountNames(db, entries.map((e) => e.userId));
    const known = entries.flatMap(({ rank, userId, score }) => {
      const account = names.get(userId);
      return account ? [{ rank, username: account.username, name: account.name, score }] : [];
    });
    send(res, { ...query, total, entries: known } satisfies LeaderboardResponse);
  }));

  app.get("/api/users/:username", answer(async (req, res) => {
    const account = await accountOf(req, res);
    if (!account) return;
    send(res, { username: account.username, name: account.name, ...(await playerProfile(db, account.userId)) } satisfies ProfileResponse);
  }));

  app.get("/api/users/:username/matches", answer(async (req, res) => {
    const query = parse(res, matchHistoryQuerySchema, req.query);
    const account = query && (await accountOf(req, res));
    if (!account) return;
    // One more than asked for shows whether there is another page.
    const found = await matchHistory(db, account.userId, { limit: query.limit + 1, before: query.cursor });
    if (!found) return fail(res, 400, "invalid_request", "cursor: is not a match of this player");
    const page = found.slice(0, query.limit);
    send(res, {
      matches: page.map((match) => ({ ...detailOf(match), you: participantId(match.seats.find((s) => s.userId === account.userId)!) })),
      nextCursor: found.length > page.length ? page.at(-1)!.id : null,
    } satisfies MatchHistoryResponse);
  }));

  app.get("/api/matches/:id", answer(async (req, res) => {
    const id = parse(res, matchIdSchema, req.params["id"], "id");
    if (id === undefined) return;
    const match = await findMatch(db, id);
    if (!match) return fail(res, 404, "not_found", "There is no match with this id.");
    send(res, detailOf(match));
  }));

  app.get("/api/stats", answer(async (_req, res) => send(res, await stats.total())));

  async function accountOf(req: Request, res: Response): Promise<AccountName | undefined> {
    const username = parse(res, usernameSchema, req.params["username"], "username");
    if (username === undefined) return undefined;
    const account = await findAccount(db, username);
    if (!account) fail(res, 404, "not_found", "There is no player with this username.");
    return account;
  }
}

/** The parsed value. If it isn't valid, the request has been refused and this is undefined. */
function parse<T extends z.ZodType>(res: Response, schema: T, value: unknown, name?: string): z.output<T> | undefined {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const { path, message } = parsed.error.issues[0]!;
  fail(res, 400, "invalid_request", [name ?? path.join("."), message].filter(Boolean).join(": "));
  return undefined;
}

const participantId = (seat: MatchSeat) => String(seat.slot);

function detailOf({ id, mode, map, endReason, durationMs, startedAt, endedAt, seats }: RecordedMatch): MatchDetail {
  return {
    matchId: id,
    mode,
    mapId: map,
    endReason: endReason as MatchDetail["endReason"],
    durationMs,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    participants: seats.map((seat) => ({
      id: participantId(seat),
      name: seat.botName ?? seat.account?.name ?? GUEST_NAME,
      bot: seat.botName !== null,
      username: seat.account?.username ?? null,
      weapon: seat.weapon as Weapon,
      placement: seat.placement,
      score: seat.score,
      eliminations: seat.eliminations,
      deaths: seat.deaths,
      damageDealt: seat.damageDealt,
      ratingBefore: seat.ratingBefore,
      ratingAfter: seat.ratingAfter,
    })),
  };
}
