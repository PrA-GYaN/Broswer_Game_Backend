/** Bots in the real room, tick by tick (S5-T01 to S5-T09, ROOM-05 to ROOM-07, GAME-10). */
import { ACTION_FIRE, MATCH_TICKS, TICK_RATE } from "@pragyan0000/arena-game-core";
import { BOT_LABEL, MATCH_SUMMARY_MESSAGE, arenaStateSchema, matchSummarySchema, type InputMsg } from "@pragyan0000/arena-protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger, setRootLogger } from "../src/logger.js";
import { BOT_FILL_TARGET, MAX_PLAYERS } from "../src/rooms/ArenaMatchRoom.js";
import { SimulatedRoom, countsDuring } from "./simulated-room.js";

const logs: Array<Record<string, unknown>> = [];
beforeEach(() => {
  logs.length = 0;
  setRootLogger(createLogger({}, { write: (line: string) => void logs.push(JSON.parse(line)) }));
});

function game(ids: string[], bots = true) {
  const room = SimulatedRoom.start({ bots });
  const joined = new Map(ids.map((id) => [id, room.join(id)]));
  const botIds = () => [...room.state.players].filter(([, p]) => p.bot).map(([id]) => id);
  const leave = (id: string) => room.onLeave(joined.get(id)!.client);
  const join = (id: string) => void joined.set(id, room.join(id));
  return { room, joined, botIds, leave, join };
}
const humans = (count: number) => Array.from({ length: count }, (_, i) => `h${i}`);
const idle: InputMsg = { seq: 1, move: { x: 0, y: 0 }, aim: 0, actions: 0, viewTick: 0 };

describe("filling with bots (R30-04-00, R30-09-00, R80-01-00)", () => {
  it("starts a lone player's match after 5 s of waiting and a 3 s countdown", () => {
    const { room, botIds } = game(["a"]);
    room.runTick();
    expect(room.state.phaseEndsAt).toBe(5 * TICK_RATE);
    expect(botIds()).toEqual([]); // while people can still come, the room shows only people
    expect(room.runUntil("countdown")).toBe(5 * TICK_RATE - 1);
    expect(botIds()).toHaveLength(5);
    expect(room.runUntil("playing")).toBe(3 * TICK_RATE);
    expect(room.state.serverTick / TICK_RATE).toBeLessThan(15);
    expect(room.state.scores.size).toBe(BOT_FILL_TARGET);
  });

  it.each([2, 5, 6, 8])("with %i humans leaves 6 participants, or no bots from 6 humans on (R30-05-00)", (count) => {
    const { room, botIds } = game(humans(count));
    room.runUntil("playing");
    expect(botIds()).toHaveLength(Math.max(0, 6 - count));
    expect(room.state.players.size).toBe(Math.max(6, count));
  });

  it("waits the full 10 s and 5 s once a second human is there", () => {
    const { room } = game(["a", "b"]);
    expect(room.runUntil("countdown")).toBe(10 * TICK_RATE);
    expect(room.runUntil("playing")).toBe(5 * TICK_RATE);
  });

  it("adds none in a room with bots off, which waits for a second human without an end in sight (R85-04-00)", () => {
    const { room, botIds, join } = game(["a"], false);
    room.runTicks(60 * TICK_RATE);
    expect(room.state).toMatchObject({ phase: "waiting", phaseEndsAt: 0, botsEnabled: false });
    join("b");
    room.runUntil("playing");
    expect(botIds()).toEqual([]);
  });
});

describe("humans coming and going during the countdown (R80-02-00)", () => {
  it("replaces one bot for each human who joins, until 8 humans are in", () => {
    const { room, botIds, join } = game(["a"]);
    room.runUntil("countdown");
    for (let n = 2; n <= MAX_PLAYERS; n++) {
      join(`late${n}`);
      expect(botIds()).toHaveLength(Math.max(0, 6 - n));
      expect(room.state.players.size).toBe(Math.max(6, n));
    }
    room.runUntil("playing");
    expect(room.state.scores.size).toBe(MAX_PLAYERS);
  });

  it("takes a human in the last tick of the countdown, never more than 6 with bots, and nobody after it (R85-01-00)", () => {
    const { room, botIds, join } = game(["a"]);
    room.runUntil("countdown");
    room.runTicks(3 * TICK_RATE - 1);
    join("last");
    room.runTick();
    expect(room.state.phase).toBe("playing");
    expect([room.state.players.size, botIds().length]).toEqual([6, 4]);
    expect(() => join("too-late")).toThrow(/already started/);
    expect(room.state.players.size).toBe(6);
    expect([...room.state.scores.keys()].sort()).toEqual([...room.state.players.keys()].sort());
  });

  it("fills a leaving human's place with a new bot, with a name and id nobody else has (R85-02-00)", () => {
    const { room, botIds, leave } = game(["a", "b", "c"]);
    room.runUntil("countdown");
    const before = botIds();
    leave("b");
    expect(botIds()).toHaveLength(4);
    expect(before.every((id) => botIds().includes(id))).toBe(true);
    expect(room.runUntil("playing")).toBe(5 * TICK_RATE); // the countdown goes on
    expect(new Set([...room.state.players.values()].map((p) => p.name)).size).toBe(6);
  });

  it("removes the bots when the last human leaves", () => {
    const { room, leave } = game(["a"]);
    room.runUntil("countdown");
    leave("a");
    expect(room.state.players.size).toBe(0);
    room.runTick();
    expect(room.state.phase).toBe("waiting");
  });

  it("keeps the match for a lone human whose slot is held", () => {
    const { room, joined, botIds } = game(["a"]);
    room.runUntil("countdown");
    room.allowReconnection = (() => Promise.reject(new Error("unused"))) as unknown as typeof room.allowReconnection;
    room.onDrop(joined.get("a")!.client);
    room.runUntil("playing");
    expect(botIds()).toHaveLength(5);
    room.onReconnect(joined.get("a")!.client);
    joined.get("a")!.send(idle);
    room.runTick();
    expect(room.state.players.get("a")!.lastProcessedSeq).toBe(1);
  });
});

describe("bot inputs take the human path (R30-03-00, R80-04-00)", () => {
  const start = () => {
    const g = game(["a"]);
    g.room.runUntil("playing");
    // One of the five has the laser.
    return { ...g, bot: g.botIds().find((id) => g.room.state.players.get(id)!.weapon === "laser")! };
  };

  it("bots move, aim and shoot with inputs that are never refused", () => {
    const { room, bot } = start();
    const at = { x: room.state.players.get(bot)!.x, y: room.state.players.get(bot)!.y };
    const counts = countsDuring(() => room.runTicks(20 * TICK_RATE));
    expect(counts).toEqual({ schema: 0, budget: 0, queue_full: 0, rate_limit: 0, cooldown: 0, dead: 0 });
    expect(room.state.players.get(bot)).not.toMatchObject(at);
    expect([...room.state.scores.values()].some((s) => s.damageDealt > 0)).toBe(true);
  });

  it("an invalid one is refused, counted as schema, and costs the bot its place, like a human", () => {
    const { room, bot } = start();
    room.botOverride = (id) => (id === bot ? [{ ...idle, x: 5, hp: 100 }] : []);
    expect(countsDuring(() => room.runTick()).schema).toBe(1);
    expect(room.state.players.has(bot)).toBe(false);
    expect(room.state.scores.get(bot)).toMatchObject({ deaths: 1 });
    expect(logs).toContainEqual(expect.objectContaining({ level: "error", msg: "bot removed", botId: bot }));
  });

  it("cooldowns, the input budget and the queue limit hold for bots too", () => {
    const { room, bot } = start();
    let seq = 0;
    const burst = (count: number, actions: number) => {
      room.botOverride = (id) => (id === bot ? Array.from({ length: count }, () => ({ ...idle, seq: ++seq, actions })) : []);
    };
    // It may have spawned on a cooldown reset, which would allow a second shot at once.
    burst(0, 0);
    room.runTick();
    burst(1, ACTION_FIRE);
    expect(countsDuring(() => room.runTicks(5)).cooldown).toBe(4); // one shot per 8 ticks
    burst(3, 0);
    const counts = countsDuring(() => room.runTicks(30));
    expect(counts.budget).toBeGreaterThan(0);
    expect(counts.queue_full).toBeGreaterThan(0);
    // Never more than 1 input per tick on average, plus what was banked.
    expect(room.state.players.get(bot)!.lastProcessedSeq).toBeLessThanOrEqual(seq);
    room.runTicks(60);
    expect(room.state.players.has(bot)).toBe(false); // over 2 s of overflow, as for humans
  });
});

describe("labels and the match summary (R30-07-00, R30-10-00, R80-05-00, R80-06-00)", () => {
  it("labels bots, and only bots, in the state", () => {
    const { room } = game(["a", "b"]);
    room.runUntil("playing");
    const { players, scores } = arenaStateSchema.parse(room.state.toJSON());
    for (const list of [players, scores]) {
      for (const [id, { name, bot }] of Object.entries(list)) {
        expect(bot).toBe(id !== "a" && id !== "b");
        expect(name.startsWith(BOT_LABEL)).toBe(bot);
      }
    }
    expect(players["a"]!.name).toBe("Name a");
  });

  it("is sent once to everyone, for every participant, also those who left, without user ids", () => {
    const { room, leave } = game(["a", "b"]);
    room.runUntil("playing");
    room.runTicks(30);
    leave("b");
    room.runUntil("ended", MATCH_TICKS + 1);
    const sent = room.sent.filter(([type]) => type === MATCH_SUMMARY_MESSAGE).map(([, message]) => matchSummarySchema.parse(message));
    expect(sent).toEqual([room.matchSummary]);
    const [summary] = sent;
    expect(summary!.matchId).toBe(room.state.matchId);
    expect(summary!.participants).toHaveLength(6);
    expect(summary!.participants.filter((p) => p.bot)).toHaveLength(4);
    expect(summary!.participants.find((p) => p.id === "b")).toMatchObject({ name: "Name b", bot: false, deaths: 1 });
    expect(JSON.stringify(summary)).not.toContain("user-");
    expect(summary!.participants.map((p) => p.placement)).toEqual(summary!.participants.map((p) => p.placement).toSorted((x, y) => x - y));

    // It adds up, and agrees with the final state. Someone who killed must have dealt damage.
    for (const p of summary!.participants) {
      expect(room.state.scores.get(p.id)).toMatchObject({ placement: p.placement, score: p.score, eliminations: p.eliminations, deaths: p.deaths, damageDealt: p.damageDealt });
      if (p.eliminations > 0) expect(p.damageDealt).toBeGreaterThan(0);
    }
    room.runUntil("disposed");
    expect(room.sent.filter(([type]) => type === MATCH_SUMMARY_MESSAGE)).toHaveLength(1);
    // The log has the user ids, and null for bots.
    const ended = logs.find((l) => l["msg"] === "match ended") as unknown as { participants: Array<{ id: string; userId: string | null; bot: boolean }> };
    expect(ended.participants.map((p) => p.userId === null)).toEqual(ended.participants.map((p) => p.bot));
    expect(ended.participants.find((p) => p.id === "b")!.userId).toBe("user-b");
  });
});

describe("an operator's kick (R30-19-00)", () => {
  it("removes a connected player and one whose slot is held, and gives the hold up", () => {
    const { room, joined } = game(["a", "b"]);
    room.runUntil("playing");
    expect(room.kickUser("nobody")).toBe(false);
    expect(room.kickUser("user-a")).toBe(true);
    expect(room.kicks).toEqual(["admin"]);
    expect(room.state.players.has("a")).toBe(false);
    const hold = Object.assign(new Promise(() => undefined), { reject: vi.fn() });
    room.allowReconnection = (() => hold) as unknown as typeof room.allowReconnection;
    room.onDrop(joined.get("b")!.client);
    expect(room.kickUser("user-b")).toBe(true);
    expect(hold.reject).toHaveBeenCalledOnce();
    expect(room.state.players.has("b")).toBe(false);
    expect(room.state.scores.get("b")).toMatchObject({ deaths: 0 }); // counted from the next tick on
    room.runTick();
    expect(room.state.scores.get("b")).toMatchObject({ deaths: 1 });
    expect(() => room.onReconnect(joined.get("b")!.client)).toThrow(/no longer in the room/);
  });
});

describe("performance with bots (R40-02-00)", () => {
  it("keeps a tick of a room full of bots far below the tick interval", () => {
    const { room } = game(["a"]);
    room.runUntil("playing");
    const times: number[] = [];
    for (let i = 0; i < 900 && room.state.phase === "playing"; i++) {
      const from = performance.now();
      room.runTick();
      times.push(performance.now() - from);
    }
    times.sort((x, y) => x - y);
    expect(times[Math.floor(times.length * 0.95)]).toBeLessThan(1000 / TICK_RATE / 4);
  });
});
