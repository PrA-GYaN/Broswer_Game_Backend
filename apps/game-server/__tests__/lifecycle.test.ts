/**
 * Sprint 4 in the real room, driven tick by tick: phases and their exact timing,
 * the lock, match identity, zone, pickups and credit in the tick pipeline, the end
 * and the results. Over real sockets: lifecycle.integration.test.ts. These rooms
 * have no bots: bots.test.ts covers those.
 */
import type * as Crypto from "node:crypto";
import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_SHIELD,
  ARENA_MAP,
  ELIMINATION_SCORE,
  FIRE_INTERVAL_TICKS,
  LAST_STANDING_SCORE,
  MATCH_PICKUPS,
  MATCH_TICKS,
  MAX_HP,
  PICKUP_RESPAWN_TICKS,
  TICK_MS,
  ZONE_RADII,
  ZONE_SHRINK_INTERVAL_TICKS,
} from "@pragyan0000/arena-game-core";
import { REQUIRED_KILL_TIMEOUT_S } from "@arena/config/env";
import { CORE_MODE, MATCH_STARTED_CODE, arenaStateSchema, type InputMsg, type MatchPhase } from "@pragyan0000/arena-protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger, setRootLogger } from "../src/logger.js";
import { MAX_PLAYERS } from "../src/rooms/ArenaMatchRoom.js";
import { MIN_PLAYERS_WITHOUT_BOTS, MatchLifecycle, PHASE_TICKS } from "../src/rooms/MatchLifecycle.js";
import { SimulatedRoom } from "./simulated-room.js";

// Every room gets the same seed, so the spawns and pickups are the same in every run.
vi.mock("node:crypto", async (original) => ({ ...(await original<typeof Crypto>()), randomInt: () => 42 }));

const logs: Array<Record<string, unknown>> = [];
beforeEach(() => {
  logs.length = 0;
  setRootLogger(createLogger({}, { write: (line: string) => void logs.push(JSON.parse(line)) }));
});
const phaseLog = () => logs.filter((l) => l["msg"] === "phase changed").map((l) => l["to"]);

const CENTRE = { x: ARENA_MAP.width / 2, y: ARENA_MAP.height / 2 };
type Joined = ReturnType<SimulatedRoom["join"]>;

/** Players who can be steered. `order` sets what each does; `play` runs ticks in which everyone sends one input. */
function game(ids: string[]) {
  const room = SimulatedRoom.start();
  const players = new Map<string, Joined & { seq: number }>();
  const join = (id: string) => void players.set(id, { ...room.join(id), seq: 0 });
  ids.forEach(join);
  const get = (id: string) => players.get(id)!;
  const send = (id: string, extra: Partial<InputMsg> = {}) =>
    get(id).send({ seq: ++get(id).seq, move: { x: 0, y: 0 }, aim: 0, actions: 0, viewTick: room.state.serverTick + 1, ...extra });
  const leave = (id: string) => {
    room.onLeave(get(id).client);
    players.delete(id);
  };
  const drop = (id: string) => {
    room.allowReconnection = (() => Promise.reject(new Error("not back in time"))) as unknown as typeof room.allowReconnection;
    room.onDrop(get(id).client);
  };
  /** One tick in which the given players walk towards their goals. */
  const toward = (goals: Record<string, { x: number; y: number }>) => {
    for (const [id, goal] of Object.entries(goals)) {
      const { x, y } = get(id).state;
      const axis = (d: number) => (Math.abs(d) <= 5 ? 0 : d > 0 ? 1 : -1);
      send(id, { move: { x: axis(goal.x - x), y: axis(goal.y - y) } });
    }
    room.runTick();
  };
  /** Walks everyone to their place, by way of a lane of their own so that nobody blocks anybody. */
  const place = (places: Record<string, { x: number; y: number }>) => {
    const walk = (via: (id: string, lane: number) => { x: number; y: number }) => {
      const goals = Object.fromEntries(Object.keys(places).map((id, i) => [id, via(id, 100 + 200 * i)]));
      for (let i = 0; i < 160; i++) toward(goals);
    };
    const from = Object.fromEntries(Object.keys(places).map((id) => [id, get(id).state.x]));
    walk((id, y) => ({ x: from[id]!, y }));
    walk((id, y) => ({ x: places[id]!.x, y }));
    walk((id) => places[id]!);
  };
  const shoot = (shooter: string, target: string) => {
    const [from, to] = [get(shooter).state, get(target).state];
    send(shooter, { actions: ACTION_FIRE, aim: Math.atan2(to.y - from.y, to.x - from.x) });
    room.runTicks(FIRE_INTERVAL_TICKS);
  };
  const kill = (shooter: string, target: string) => {
    for (let i = 0; i < 20 && get(target).state.alive; i++) shoot(shooter, target);
    expect(get(target).state.alive).toBe(false);
  };
  const scores = () => (room.state.toJSON() as { scores: Record<string, { eliminations: number; score: number; placement: number }> }).scores;
  return { room, join, get, send, leave, drop, toward, place, shoot, kill, scores };
}
/** Around the centre: inside every zone, within range of each other, no two on one line of fire. */
const SPOTS = [
  { x: CENTRE.x - 60, y: CENTRE.y },
  { x: CENTRE.x + 60, y: CENTRE.y },
  { x: CENTRE.x, y: CENTRE.y + 60 },
];
/** A match in which everyone stands near the centre. */
function playing(ids: string[]) {
  const g = game(ids);
  g.room.runUntil("playing");
  const goals = Object.fromEntries(ids.map((id, i) => [id, SPOTS[i]!]));
  g.place(goals);
  return { ...g, goals };
}

describe("waiting (R30-02-00, R80-05-00)", () => {
  it("lasts exactly 10 s from the first join, and passes through filling", () => {
    expect(PHASE_TICKS).toEqual({ waiting: 300, countdown: 150, waitingAlone: 150, countdownAlone: 90, ended: 300 });
    const { room, join } = game([]);
    room.runTicks(1_000); // nobody here: the wait has not begun
    expect(room.state).toMatchObject({ phase: "waiting", phaseEndsAt: 0 });
    join("a");
    room.runTicks(200);
    expect(room.state.phaseEndsAt).toBe(0); // no end in sight without a second player
    join("b"); // doesn't restart the wait
    room.runTicks(1);
    expect(room.state.phaseEndsAt).toBe(1_300);
    expect(room.runUntil("countdown")).toBe(99);
    expect(phaseLog()).toEqual(["filling", "countdown"]);
  });

  it("ends at once with 8 players", () => {
    const { room, join } = game(Array.from({ length: MAX_PLAYERS - 1 }, (_, i) => `p${i}`));
    room.runTicks(10);
    expect(room.state.phase).toBe("waiting");
    join("p7");
    room.runTick();
    expect(room.state.phase).toBe("countdown");
  });

  it("goes on for a lone player, until a second one joins (R85-01)", () => {
    const { room, join } = game(["a"]);
    room.runTicks(2_000);
    expect(room.state.phase).toBe("waiting");
    join("b");
    room.runTick();
    expect(room.state.phase).toBe("countdown");
  });

  it("doesn't count a player who has lost their connection as the second one", () => {
    const { room, join, drop } = game(["a", "b"]);
    drop("b");
    room.runTicks(400);
    expect(room.state.phase).toBe("waiting");
    join("c");
    room.runTick();
    expect(room.state.phase).toBe("countdown");
  });

  it("starts again from 10 s if everyone left before the next player joined", () => {
    const { room, join, leave } = game(["a"]);
    room.runTicks(250);
    leave("a");
    room.runTicks(20);
    expect(room.state.phaseEndsAt).toBe(0);
    join("b");
    join("c");
    expect(room.runUntil("countdown")).toBe(300);
  });
});

describe("countdown (R30-05-00, R30-06-00)", () => {
  it("lasts 5 s, lets players join, then locks the room and refuses a seat used too late (R85-03)", () => {
    const { room, join } = game(["a", "b"]);
    room.runUntil("countdown");
    room.runTicks(149);
    expect(room.state.phase).toBe("countdown");
    join("late");
    expect([room.locks, room.hasReachedMaxClients()]).toEqual([0, false]);
    room.runTick();
    expect(room.state.phase).toBe("playing");
    expect([room.locks, room.hasReachedMaxClients()]).toEqual([1, true]);
    expect(Object.keys(room.state.toJSON().scores as object).sort()).toEqual(["a", "b", "late"]);
    expect(() => room.join("too-late")).toThrow(expect.objectContaining({ code: MATCH_STARTED_CODE }));
    expect(room.state.players.size).toBe(3);
  });

  it("goes back to waiting, unlocked, when fewer than 2 players remain (R85-02)", () => {
    const { room, join, leave } = game(["a", "b"]);
    room.runUntil("countdown");
    room.runTicks(100);
    leave("b");
    room.runTick();
    expect(room.state.phase).toBe("waiting");
    expect([room.locks, room.hasReachedMaxClients()]).toEqual([0, false]);
    // Its 10 s are over, so the next player starts a new, full countdown.
    join("c");
    room.runTick();
    expect(room.state.phase).toBe("countdown");
    expect(room.runUntil("playing")).toBe(150);
  });

  it("goes on while a dropped player's slot is held", () => {
    const { room, drop } = game(["a", "b"]);
    room.runUntil("countdown");
    drop("b");
    expect(room.runUntil("playing")).toBe(150);
    expect(room.state.scores.has("b")).toBe(true);
  });
});

describe("inputs outside playing (R30-09-00)", () => {
  it("are acknowledged but do nothing, and none is left for the start of the match", () => {
    const { room, get, send } = game(["a", "b"]);
    room.runTicks(20); // settles players who spawned on top of each other
    const start = { x: get("a").state.x, y: get("a").state.y, aim: 0 };
    const all = ACTION_FIRE | ACTION_DASH | ACTION_SHIELD;
    while (room.state.phase !== "playing") {
      for (let i = 0; i < 3; i++) send("a", { move: { x: 1, y: 1 }, aim: 2, actions: all });
      room.runTick();
      expect(get("a").state.lastProcessedSeq).toBe(get("a").seq);
    }
    expect(room.kicks).toEqual([]);
    room.runTicks(5);
    expect(get("a").state).toMatchObject({ ...start, fireReadyAt: 0, dashReadyAt: 0, shieldReadyAt: 0, shieldUntil: 0 });
    send("a", { aim: 2, actions: all });
    room.runTick();
    expect(get("a").state.aim).toBe(2);
    expect(get("a").state.shieldUntil).toBeGreaterThan(room.state.serverTick);
  });

  it("has no zone, pickups, scores or match id before the match", () => {
    const { room } = game(["a", "b"]);
    room.runUntil("countdown");
    expect(arenaStateSchema.parse(room.state.toJSON())).toMatchObject({
      matchId: "",
      mapId: ARENA_MAP.id,
      zone: { radius: 0, nextRadius: 0, shrinksAt: 0 },
      pickups: {},
      scores: {},
    });
    expect(room.matchRecord).toBeUndefined();
  });
});

describe("the match record (R30-08-00)", () => {
  it("is made when playing starts, and stays the same through a reconnection and the end (R80-08-00)", () => {
    const room = SimulatedRoom.start({ region: "singapore", serverVersion: "abc123" });
    const [a] = [room.join("a"), room.join("b")];
    room.runUntil("playing");
    const record = room.matchRecord!;
    const { seed } = logs.find((l) => l["msg"] === "arena room created")!;
    expect(record).toEqual({ id: room.state.matchId, seed, map: ARENA_MAP.id, mode: CORE_MODE, region: "singapore", serverVersion: "abc123", startedAt: expect.any(Date) });
    expect(arenaStateSchema.safeParse(room.state.toJSON()).success).toBe(true);

    room.allowReconnection = (() => Promise.reject(new Error("unused"))) as unknown as typeof room.allowReconnection;
    room.onDrop(a.client);
    room.runTicks(30);
    room.onReconnect(a.client);
    room.runTicks(30);
    expect(room.matchRecord).toBe(record);
    room.runUntil("disposed");
    expect(room.matchRecord).toBe(record);
    expect(room.state.matchId).toBe(record.id);
  });

  it("puts its id on every log line from the start of the match on (R40-05-00)", () => {
    const { room } = game(["a", "b"]);
    room.runUntil("disposed");
    const { id } = room.matchRecord!;
    const started = logs.findIndex((l) => l["msg"] === "match started");
    for (const line of logs.slice(0, started)) expect(line["matchId"]).toBeNull();
    for (const line of logs.slice(started)) expect(line["matchId"]).toBe(id);
    expect(logs[started]).toMatchObject({ map: ARENA_MAP.id, mode: CORE_MODE, region: "local", serverVersion: null, players: 2 });
    expect(logs.find((l) => l["msg"] === "match ended")).toMatchObject({ reason: expect.any(String), participants: expect.any(Array) });
  });
});

describe("zone and pickups in the tick pipeline (R55-01-00)", () => {
  it("syncs the zone, shrinks it 30 s after the start and hurts a player outside on every tick", () => {
    const g = game(["in", "out"]);
    g.room.runUntil("playing");
    const start = g.room.state.serverTick;
    expect(g.room.state.zone).toMatchObject({ ...CENTRE, radius: ZONE_RADII[0], nextRadius: ZONE_RADII[1], shrinksAt: start + ZONE_SHRINK_INTERVAL_TICKS });
    // The top left corner has no pickup that could heal them, unless one happens to be on it.
    while (g.room.state.serverTick < g.room.state.zone.shrinksAt - 1) g.toward({ in: CENTRE, out: { x: 20, y: 20 } });
    let hp = g.get("out").state.hp;
    expect(g.room.state.zone.radius).toBe(ZONE_RADII[0]);
    for (let i = 0; i < 10; i++) {
      g.room.runTick();
      expect(g.get("out").state.hp).toBe(--hp);
      expect(g.get("in").state.hp).toBe(MAX_HP);
    }
    expect(g.room.state.zone).toMatchObject({ radius: ZONE_RADII[1], nextRadius: ZONE_RADII[2], shrinksAt: start + 2 * ZONE_SHRINK_INTERVAL_TICKS });
  });

  it("syncs pickups, and removes and replaces one that is collected", () => {
    const g = game(["a", "b"]);
    g.room.runUntil("playing");
    const ids = () => [...g.room.state.pickups.keys()];
    expect([...g.room.state.pickups.values()].map((p) => p.kind).sort()).toEqual([...MATCH_PICKUPS].sort());
    const [id, target] = [...g.room.state.pickups.entries()][0]!;
    const goal = { x: target.x, y: target.y };
    for (let i = 0; i < 400 && ids().includes(id); i++) g.toward({ a: goal });
    expect(ids()).not.toContain(id);
    const after = ids().length;
    g.room.runTicks(PICKUP_RESPAWN_TICKS);
    expect(ids().length).toBeGreaterThan(after);
    expect(arenaStateSchema.safeParse(g.room.state.toJSON()).success).toBe(true);
  });
});

describe("the end of the match (R80-04-00)", () => {
  it("comes at 180 s with several players alive, who are ranked by score", () => {
    const { room, goals, toward, kill, scores } = playing(["a", "b", "c"]);
    const start = room.state.phaseEndsAt - MATCH_TICKS;
    kill("a", "c");
    while (room.state.serverTick < start + MATCH_TICKS - 1) toward({ a: goals["a"]!, b: goals["b"]! });
    expect(room.state.phase).toBe("playing");
    room.runTick();
    expect(room.state.phase).toBe("ended");
    expect(room.state.serverTick).toBe(start + MATCH_TICKS);
    expect(scores()).toMatchObject({
      a: { eliminations: 1, score: ELIMINATION_SCORE + 180, placement: 1 },
      b: { eliminations: 0, score: 180, placement: 2 },
      c: { eliminations: 0, placement: 3 },
    });
  });

  it("comes in the tick that leaves one player, with the credit and the bonus", () => {
    const { room, kill, scores } = playing(["a", "b"]);
    kill("a", "b");
    expect(room.state.phase).toBe("ended");
    expect(logs.find((l) => l["msg"] === "match ended")).toMatchObject({ reason: "elimination" });
    const { a, b } = scores();
    expect(a!.score - b!.score).toBe(ELIMINATION_SCORE + LAST_STANDING_SCORE);
    expect([a!.placement, b!.placement]).toEqual([1, 2]);
  });

  it("counts a player whose hold runs out, or who leaves, as eliminated with a placement (R85-04, R85-05)", () => {
    const { room, get, drop, leave, shoot, scores } = playing(["a", "b", "c"]);
    drop("c");
    room.runTicks(30);
    shoot("a", "c");
    expect(get("c").state.hp).toBeLessThan(MAX_HP); // held, and still a target
    expect(room.state.phase).toBe("playing");
    leave("c"); // what Colyseus calls when the 20 s are over
    room.runTick();
    expect(room.state.phase).toBe("playing");
    expect(room.state.players.has("c")).toBe(false);
    leave("b");
    room.runTick();
    expect(room.state.phase).toBe("ended");
    expect(scores()).toMatchObject({ a: { eliminations: 0, placement: 1 }, b: { placement: 2 }, c: { placement: 3 } });
  });
});

describe("results (R80-07-00)", () => {
  it("stay for 10 s with everything frozen, then the room closes itself once", () => {
    const { room, get, send, leave, kill } = playing(["a", "b", "c"]);
    kill("a", "b");
    kill("a", "c");
    expect(room.state.phase).toBe("ended");
    const snapshot = () => {
      const { serverTick: _tick, players, ...rest } = arenaStateSchema.parse(room.state.toJSON());
      return { ...rest, a: { ...players["a"], lastProcessedSeq: 0 } };
    };
    const results = snapshot();
    // It ended up to one fire interval ago.
    const left = room.state.phaseEndsAt - room.state.serverTick;
    expect(left).toBeGreaterThan(PHASE_TICKS.ended - FIRE_INTERVAL_TICKS);
    expect(left).toBeLessThanOrEqual(PHASE_TICKS.ended);
    leave("b");
    for (let i = 1; i < left; i++) {
      send("a", { move: { x: 1, y: 0 }, actions: ACTION_FIRE, aim: 1 });
      room.runTick();
      expect(snapshot()).toEqual(results);
    }
    expect(get("a").state.lastProcessedSeq).toBe(get("a").seq);
    expect(room.closed).toBe(false);
    room.runTick();
    expect([room.closed, room.state.phase]).toEqual([true, "disposed"]);
    const { serverTick } = room.state;
    room.closed = false;
    room.runTicks(5);
    expect([room.closed, room.state.serverTick]).toEqual([false, serverTick]);
  });
});

describe("a full round", () => {
  it("goes through every phase in order, within the 210 s drain budget (R40-04-00)", () => {
    const { room, toward } = game(["a", "b"]);
    const seen: MatchPhase[] = [];
    while (!room.closed) {
      if (seen.at(-1) !== room.state.phase) seen.push(room.state.phase);
      toward({ a: SPOTS[0]!, b: SPOTS[1]! });
    }
    expect([...seen, room.state.phase]).toEqual(["waiting", "countdown", "playing", "ended", "disposed"]);
    expect(phaseLog()).toEqual(["filling", "countdown", "playing", "ended", "disposed"]);
    expect(room.state.serverTick).toBe(300 + 150 + MATCH_TICKS + 300);
    expect((room.state.serverTick * TICK_MS) / 1000).toBeLessThanOrEqual(REQUIRED_KILL_TIMEOUT_S);
  });

  it("with 8 players keeps a tick far below the tick interval (R40-03-00)", () => {
    const ids = Array.from({ length: MAX_PLAYERS }, (_, i) => `p${i}`);
    const { room, get, send } = game(ids);
    room.runUntil("playing");
    const times: number[] = [];
    for (let i = 0; i < 600 && room.state.phase === "playing"; i++) {
      for (const id of ids) send(id, { move: { x: get(id).state.x < CENTRE.x ? 1 : -1, y: 0 }, actions: ACTION_FIRE | ACTION_DASH });
      const from = performance.now();
      room.runTick();
      times.push(performance.now() - from);
    }
    times.sort((a, b) => a - b);
    // The 95th percentile, not the maximum: one slow tick on a busy CI runner is the scheduler.
    expect(times[Math.floor(times.length * 0.95)]).toBeLessThan(TICK_MS / 4);
  });
});

describe("MatchLifecycle", () => {
  it("never leaves playing by itself, and needs 2 players without bots even in a room for one", () => {
    const lifecycle = new MatchLifecycle();
    expect(MIN_PLAYERS_WITHOUT_BOTS).toBe(2);
    lifecycle.playerJoined(0);
    expect(lifecycle.next(1e6, { slots: 1, connected: 1, capacity: 1, botsEnabled: false })).toBeUndefined();
    lifecycle.enter("playing", 10);
    expect(lifecycle.endsAt).toBe(10 + MATCH_TICKS);
    expect(lifecycle.next(1e6, { slots: 0, connected: 0, capacity: 8, botsEnabled: true })).toBeUndefined();
  });
});
