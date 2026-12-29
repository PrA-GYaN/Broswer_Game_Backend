/**
 * The admin commands (AUTH-11, AUTH-12, RES-07): ban, unban, kick and lb:rebuild. Each needs the
 * operator's name and a reason and leaves an entry in admin_audit_log. Run them
 * with `pnpm admin` (scripts/admin.ts).
 */
import { parseArgs } from "node:util";
import { activeBan, banUser, findUsers, recordKick, recordOutcome, recordRebuild, unbanUser, type Database } from "@arena/db";
import type { Redis } from "ioredis";
import { rebuildLeaderboards } from "../results/leaderboards.js";
import { requestKick, type KickResult } from "./kickChannel.js";

export const USAGE = `Usage:
  pnpm admin ban   <user id or name> --reason <text> --by <your name> [--hours <n>]
  pnpm admin unban <user id or name> --reason <text> --by <your name>
  pnpm admin kick  <user id or name> --reason <text> --by <your name>
  pnpm admin lb:rebuild --reason <text> --by <your name>

ban keeps a player out (for good, or for --hours) and removes them from their match.
kick only removes them from their match. The server logs show the user id of every player.
lb:rebuild recreates every leaderboard in Redis from the database. Matches can go on meanwhile.`;

export interface CommandResult {
  readonly ok: boolean;
  readonly message: string;
}
const failed = (message: string): CommandResult => ({ ok: false, message });
const succeeded = (message: string): CommandResult => ({ ok: true, message });

export async function runAdminCommand(args: string[], db: Database, redis: Redis, now: () => number = Date.now): Promise<CommandResult> {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { reason: { type: "string" }, by: { type: "string" }, hours: { type: "string" } } });
  } catch (error) {
    return failed(`${(error as Error).message}\n\n${USAGE}`);
  }
  const [command, target, ...rest] = parsed.positionals;
  const { reason, by: operator, hours } = parsed.values;
  if (!command || !["ban", "unban", "kick", "lb:rebuild"].includes(command) || (command === "lb:rebuild" ? target !== undefined : !target) || rest.length > 0) return failed(USAGE);
  if (!reason?.trim() || !operator?.trim()) return failed(`--reason and --by are required.\n\n${USAGE}`);
  if (hours !== undefined && (command !== "ban" || !(Number(hours) > 0 && Number(hours) <= 87_600))) return failed(`--hours only goes with ban, and is a number above 0.\n\n${USAGE}`);

  if (!target) return rebuild(db, redis, { reason: reason.trim(), operator: operator.trim() });

  const users = await findUsers(db, target);
  if (users.length === 0) return failed(`No user has the id or name "${target}". Nothing was changed.`);
  if (users.length > 1) {
    const list = users.map((u) => `  ${u.id}  ${u.name}  ${u.isAnonymous ? "guest" : "account"}, since ${u.createdAt.toISOString()}`);
    return failed(`Several users are called "${target}". Nothing was changed. Use one of these ids:\n${list.join("\n")}`);
  }
  const [{ id: userId, name }] = users as [(typeof users)[number]];
  const who = `${name} (${userId})`;
  const action = { userId, reason: reason.trim(), operator: operator.trim() };

  if (command === "unban") {
    const result = await unbanUser(db, action);
    return result === "unbanned" ? succeeded(`${who} is no longer banned.`) : failed(`${who} is not banned. Nothing was changed.`);
  }

  if (command === "ban") {
    const expiresAt = hours === undefined ? null : new Date(now() + Number(hours) * 3_600_000);
    const result = await banUser(db, { ...action, expiresAt });
    if (result === "unknown_user") return failed(`${who} no longer exists. Nothing was changed.`);
    const ban = result === "already_banned" ? await activeBan(db, userId) : { expiresAt };
    const until = ban?.expiresAt ? `until ${ban.expiresAt.toISOString()}` : "for good";
    const banned = result === "already_banned" ? `${who} was already banned ${until}; that ban stays as it is.` : `${who} is banned ${until}.`;
    // The ban stands whatever happens here. Repeating the command tries the removal again.
    const removal = await kick(redis, userId);
    return { ok: result === "banned" && removal.ok, message: `${banned}\n${removal.message}` };
  }

  const entry = await recordKick(db, action);
  const removal = await kick(redis, userId);
  await recordOutcome(db, entry, removal.log);
  return { ok: removal.ok && removal.found, message: `${who}: ${removal.message}` };
}

async function rebuild(db: Database, redis: Redis, by: { reason: string; operator: string }): Promise<CommandResult> {
  const entry = await recordRebuild(db, by);
  try {
    const { global, weekly } = await rebuildLeaderboards(db, redis);
    await recordOutcome(db, entry, { outcome: "rebuilt", global, weekly });
    return succeeded(`Rebuilt ${global} global and ${weekly} weekly leaderboards.`);
  } catch (error) {
    await recordOutcome(db, entry, { outcome: "failed" });
    return failed(`The leaderboards could not be rebuilt (${(error as Error).message}). Run the command again.`);
  }
}

async function kick(redis: Redis, userId: string): Promise<CommandResult & { found: boolean; log: Record<string, unknown> }> {
  let result: KickResult;
  try {
    result = await requestKick(redis, userId);
  } catch (error) {
    return { ok: false, found: false, message: `The game servers could not be reached (${(error as Error).message}). Any match they are in goes on.`, log: { outcome: "servers_unreachable" } };
  }
  const { servers, answered, rooms } = result;
  const complete = servers > 0 && answered >= servers;
  const found = rooms.length > 0;
  const log = { outcome: found ? "kicked" : complete ? "not_connected" : "no_answer", rooms, servers, answered };
  const missing = servers === 0 ? "No game server is running." : `Only ${answered} of ${servers} game servers answered, so they may still be in a match.`;
  const what = found ? `Removed from ${rooms.length === 1 ? "room" : "rooms"} ${rooms.join(", ")}.` : complete ? "Not in any room right now." : "";
  return { ok: complete, found, message: [what, complete ? "" : missing].filter(Boolean).join(" "), log };
}
