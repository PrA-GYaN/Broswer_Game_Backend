/**
 * How many are playing right now (API-05, API-06, SRS §9.3).
 *
 *   stats:process:{processId}  the counts of one server process. Expires when the
 *                              process stops reporting (R85-13-00)
 *   stats:processes            set: the processes that have reported
 *   stats:ccu                  the total over all processes, kept for 10 s
 *
 * A process without rooms doesn't report: that keeps an idle server from using up the
 * free Redis plan's commands.
 */
import { statsResponseSchema, type StatsResponse } from "@pragyan0000/arena-protocol";
import type { Redis } from "ioredis";
import { rootLogger } from "../logger.js";

const REPORT_INTERVAL_MS = 5_000;
export const REPORT_TTL_S = 15;
export const TOTAL_TTL_S = 10;
const PROCESSES = "stats:processes";
const TOTAL = "stats:ccu";
const processKey = (id: string) => `stats:process:${id}`;

export interface CountedRoom {
  /** Humans with a connection, and bots. */
  readonly occupancy: { readonly humans: number; readonly bots: number };
}

const rooms = new Set<CountedRoom>();
/** Rooms are counted from their creation to their end. */
export const countedRooms = {
  add: (room: CountedRoom) => void rooms.add(room),
  remove: (room: CountedRoom) => void rooms.delete(room),
};

/** The counts of this process. */
export function processStats(): StatsResponse {
  let [humans, bots] = [0, 0];
  for (const { occupancy } of rooms) {
    humans += occupancy.humans;
    bots += occupancy.bots;
  }
  return { humans, bots, rooms: rooms.size };
}

export class LiveStats {
  #timer: NodeJS.Timeout | undefined;
  #reported = false;

  constructor(
    private readonly redis: Redis,
    private readonly processId: () => string,
  ) {}

  start(): void {
    this.#timer = setInterval(() => {
      this.report().catch((err: unknown) => rootLogger().warn({ err, component: "stats" }, "live stats could not be reported"));
    }, REPORT_INTERVAL_MS);
    this.#timer.unref();
  }

  async report(): Promise<void> {
    const own = processStats();
    if (own.rooms === 0) {
      if (this.#reported) await this.redis.del(processKey(this.processId()));
      this.#reported = false;
      return;
    }
    this.#reported = true;
    await this.redis.set(processKey(this.processId()), JSON.stringify(own), "EX", REPORT_TTL_S);
    await this.redis.sadd(PROCESSES, this.processId());
  }

  /** The total over all processes. The first to ask works it out, and everyone gets that answer for 10 s. */
  async total(): Promise<StatsResponse> {
    const cached = read(await this.redis.get(TOTAL));
    if (cached) return cached;

    const others = (await this.redis.smembers(PROCESSES)).filter((id) => id !== this.processId());
    const reports = others.length === 0 ? [] : (await this.redis.mget(others.map(processKey))).map(read);
    const total = { ...processStats() };
    for (const report of reports) {
      total.humans += report?.humans ?? 0;
      total.bots += report?.bots ?? 0;
      total.rooms += report?.rooms ?? 0;
    }
    // Those that have stopped. One that is only late adds itself again.
    const gone = others.filter((_, i) => !reports[i]);
    if (gone.length > 0) await this.redis.srem(PROCESSES, ...gone);
    const first = await this.redis.set(TOTAL, JSON.stringify(total), "EX", TOTAL_TTL_S, "NX");
    return first ? total : (read(await this.redis.get(TOTAL)) ?? total);
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    if (this.#reported) await this.redis.del(processKey(this.processId())).catch(() => undefined);
  }
}

function read(value: string | null | undefined): StatsResponse | undefined {
  return value ? statsResponseSchema.parse(JSON.parse(value)) : undefined;
}
