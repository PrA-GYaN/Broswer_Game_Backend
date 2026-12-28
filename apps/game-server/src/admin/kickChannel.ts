/**
 * Removing a player from their match, whichever server process it runs on
 * (AUTH-12, S5-T17). The admin command publishes a request in Redis; every
 * server process answers with the rooms it removed the player from.
 */
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { z } from "zod";
import { rootLogger } from "../logger.js";

const REQUESTS = "arena:admin:kick";
const replyChannel = (id: string) => `arena:admin:kick:${id}`;
export const REPLY_TIMEOUT_MS = 3_000;
/**
 * A player who was matched just before the kick may not have connected yet. They are
 * kept out for a little longer than Colyseus keeps their seat (15 s).
 */
export const BLOCK_MS = 20_000;

const requestSchema = z.strictObject({ id: z.uuid(), userId: z.string().min(1) });
const replySchema = z.strictObject({ rooms: z.array(z.string()) });

export interface KickableRoom {
  readonly roomId: string;
  /** Removes the player for good. False if they aren't in this room. */
  kickUser(userId: string): boolean;
}

const rooms = new Set<KickableRoom>();
const blocked = new Map<string, number>();

/** Rooms are listed here from their creation to their end. */
export const liveRooms = {
  add: (room: KickableRoom) => void rooms.add(room),
  remove: (room: KickableRoom) => void rooms.delete(room),
};

/** Whether this player has just been removed, so that a seat they still hold must not be used. */
export function isBlocked(userId: string, now = Date.now()): boolean {
  return (blocked.get(userId) ?? 0) > now;
}

/** Removes a player from every room of this process. Returns those they were in. */
export function kickEverywhere(userId: string, now = Date.now()): string[] {
  for (const [id, until] of blocked) if (until <= now) blocked.delete(id);
  blocked.set(userId, now + BLOCK_MS);
  return [...rooms].filter((room) => room.kickUser(userId)).map((room) => room.roomId);
}

/** Listens for kick requests until `stop` is called. */
export async function serveKicks(redis: Redis): Promise<{ stop: () => Promise<void> }> {
  const subscriber = redis.duplicate({ enableOfflineQueue: true, commandTimeout: undefined, maxRetriesPerRequest: null });
  subscriber.on("error", (error) => rootLogger().warn({ err: error, component: "admin" }, "kick channel: Redis connection problem"));
  subscriber.on("message", (_channel, message) => {
    const request = requestSchema.safeParse(parse(message));
    if (!request.success) return;
    const { id, userId } = request.data;
    const kicked = kickEverywhere(userId);
    rootLogger().info({ component: "admin", userId, rooms: kicked }, "kick requested by an operator");
    redis.publish(replyChannel(id), JSON.stringify({ rooms: kicked })).catch((error: Error) => rootLogger().error({ err: error, component: "admin" }, "kick reply failed"));
  });
  await subscriber.subscribe(REQUESTS);
  return { stop: async () => void (await subscriber.quit().catch(() => undefined)) };
}

export interface KickResult {
  /** Server processes that were listening, and how many of them answered in time. */
  readonly servers: number;
  readonly answered: number;
  readonly rooms: readonly string[];
}

/** Asks every server process to remove a player and collects their answers. */
export async function requestKick(redis: Redis, userId: string, timeoutMs = REPLY_TIMEOUT_MS): Promise<KickResult> {
  const id = randomUUID();
  const subscriber = redis.duplicate();
  try {
    const replies: string[][] = [];
    let servers = Infinity;
    let done = () => {};
    const complete = new Promise<void>((resolve) => (done = resolve));
    subscriber.on("message", (_channel, message) => {
      const reply = replySchema.safeParse(parse(message));
      if (reply.success) replies.push(reply.data.rooms);
      if (replies.length >= servers) done();
    });
    await subscriber.subscribe(replyChannel(id));
    servers = await redis.publish(REQUESTS, JSON.stringify({ id, userId }));
    if (replies.length >= servers) done();
    const timer = setTimeout(done, timeoutMs);
    await complete;
    clearTimeout(timer);
    return { servers, answered: replies.length, rooms: replies.flat() };
  } finally {
    subscriber.disconnect();
  }
}

function parse(message: string): unknown {
  try {
    return JSON.parse(message);
  } catch {
    return undefined;
  }
}
