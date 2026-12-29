/**
 * Sprint 7 on the server: the weapon a player joins with, guns in the real room tick by
 * tick, the capped head start, and what clients are told about bullets. The rules
 * themselves are tested in game-core's bullets.test.ts.
 */
import type * as Crypto from "node:crypto";
import type { MatchResult } from "@arena/db";
import { ACTION_DASH, ACTION_FIRE, ACTION_RELOAD, ACTION_SHIELD, GUNS, LASER_DAMAGE, MAX_HEAD_START_TICKS, MAX_HP, WEAPON_IDS, bulletDistance } from "@pragyan0000/arena-game-core";
import {
  BULLET_END_MESSAGE,
  BULLET_START_MESSAGE,
  WEAPONS,
  arenaJoinOptions,
  arenaStateSchema,
  bulletEndMsgSchema,
  bulletStartMsgSchema,
  matchSummarySchema,
  type BulletEnd,
  type BulletStart,
  type InputMsg,
  type Weapon,
} from "@pragyan0000/arena-protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger, setRootLogger } from "../src/logger.js";
import { setResultSink } from "../src/results/sink.js";
import { INVALID_JOIN_OPTIONS_CODE, checkJoinOptions } from "../src/rooms/ArenaMatchRoom.js";
import { headStartTicks } from "../src/rooms/headStart.js";
import { SimulatedRoom, countsDuring } from "./simulated-room.js";

vi.mock("node:crypto", async (original) => ({ ...(await original<typeof Crypto>()), randomInt: () => 42 }));

let results: MatchResult[];
beforeEach(() => {
  results = [];
  setResultSink((result) => void results.push(result));
  setRootLogger(createLogger({ level: "silent" }));
});
afterEach(() => setResultSink(undefined));

/** Players with these weapons in a room without a match, or in one that has just started its match. */
function setup(weapons: Record<string, Weapon | undefined>, { match = false } = {}) {
  const room = match ? SimulatedRoom.start() : SimulatedRoom.practice();
  const players = new Map(Object.entries(weapons).map(([id, weapon]) => [id, { ...room.join(id, `user-${id}`, weapon), seq: 0 }]));
  if (match) room.runUntil("playing");
  const get = (id: string) => players.get(id)!;
  const send = (id: string, extra: Partial<InputMsg> = {}) => get(id).send({ seq: ++get(id).seq, move: { x: 0, y: 0 }, aim: 0, actions: 0, viewTick: room.state.serverTick, ...extra });
  const aimAt = (id: string, other: string) => Math.atan2(get(other).state.y - get(id).state.y, get(other).state.x - get(id).state.x);
  const distance = (a: string, b: string) => Math.hypot(get(a).state.x - get(b).state.x, get(a).state.y - get(b).state.y);
  /** Walks a player to a distance from another who stands still. */
  const approach = (id: string, other: string, to: number) => {
    for (let i = 0; i < 400; i++) {
      const away = distance(id, other);
      if (Math.abs(away - to) <= 8) return;
      const heading = aimAt(id, other) + (away > to ? 0 : Math.PI);
      const axis = (v: number) => (v > 0.38 ? 1 : v < -0.38 ? -1 : 0);
      send(id, { move: { x: axis(Math.cos(heading)), y: axis(Math.sin(heading)) } });
      room.runTick();
    }
    throw new Error("never got there");
  };
  const events = () => {
    const of = <T>(type: string, schema: { parse(message: unknown): T[] }) => room.sent.filter(([t]) => t === type).flatMap(([, message]) => schema.parse(message));
    return { starts: of<BulletStart>(BULLET_START_MESSAGE, bulletStartMsgSchema), ends: of<BulletEnd>(BULLET_END_MESSAGE, bulletEndMsgSchema) };
  };
  return { room, get, send, aimAt, approach, distance, events };
}

describe("the weapon a player joins with (R80-01-00, R80-02-00)", () => {
  it("is one of game-core's", () => {
    expect(WEAPONS).toEqual(WEAPON_IDS);
  });

  it("is what they picked, with a full magazine, and the laser if they picked none", () => {
    const { get, room } = setup({ laser: "laser", pistol: "pistol", smg: "smg", shotgun: "shotgun", sniper: "sniper", none: undefined });
    room.runTick();
    for (const id of WEAPONS) expect(get(id).state).toMatchObject({ weapon: id, ammo: id === "laser" ? 0 : GUNS[id].magazine });
    expect(get("none").state.weapon).toBe("laser");
    expect(arenaStateSchema.safeParse(room.state.toJSON()).success).toBe(true);
  });

  it("is refused if it is unknown, before a room is looked for and again in the room", () => {
    const refused = expect.objectContaining({ code: INVALID_JOIN_OPTIONS_CODE, message: expect.stringMatching(/weapon/) });
    expect(() => checkJoinOptions({ ...arenaJoinOptions(), weapon: "railgun" })).toThrow(refused);
    const room = SimulatedRoom.start();
    expect(() => room.join("a", "user-a", "railgun" as Weapon)).toThrow(refused);
    expect(room.state.players.size).toBe(0);
  });

  it("stays the same after reconnecting, with the ammo and the reload as they are by then (R85-08-00)", () => {
    const { room, get, send } = setup({ a: "shotgun", b: "laser" });
    send("a", { actions: ACTION_FIRE });
    room.runTick();
    send("a", { actions: ACTION_RELOAD });
    room.runTick();
    const { reloadUntil } = get("a").state;
    expect([get("a").state.ammo, reloadUntil]).toEqual([GUNS.shotgun.magazine - 1, room.state.serverTick + GUNS.shotgun.reloadTicks]);
    room.allowReconnection = (() => new Promise(() => undefined)) as unknown as typeof room.allowReconnection;
    room.onDrop(get("a").client);
    room.runTicks(10);
    room.onReconnect(get("a").client);
    expect(get("a").state).toMatchObject({ weapon: "shotgun", ammo: GUNS.shotgun.magazine - 1, reloadUntil });
    room.runTicks(reloadUntil - room.state.serverTick);
    expect(get("a").state).toMatchObject({ weapon: "shotgun", ammo: GUNS.shotgun.magazine, reloadUntil: 0 });
  });

  it("is every one of the five among the bots of a lone player", () => {
    const room = SimulatedRoom.start({ bots: true });
    room.join("a", "user-a", "sniper");
    room.runUntil("playing");
    expect([...room.state.players.values()].filter((p) => p.bot).map((p) => p.weapon).sort()).toEqual([...WEAPONS].sort());
  });

  it("is in the summary, the state and the result, also of somebody who left (R80-12-00)", () => {
    const { room, get } = setup({ a: "smg", b: "sniper", c: undefined }, { match: true });
    room.onLeave(get("b").client);
    room.runUntil("ended");
    const { participants } = matchSummarySchema.parse(room.matchSummary);
    expect(Object.fromEntries(participants.map((p) => [p.id, p.weapon]))).toEqual({ a: "smg", b: "sniper", c: "laser" });
    expect(Object.fromEntries(results[0]!.players.map((p) => [p.userId, p.weapon]))).toEqual({ "user-a": "smg", "user-b": "sniper", "user-c": "laser" });
  });
});

describe("the head start (R80-08-00)", () => {
  it("is the smoothed RTT in whole ticks, never more than 100 ms, and 0 while it is unknown", () => {
    expect([undefined, 0, 33, 34, 67, 99.9, 100, 101, 300, 1e9, Infinity].map(headStartTicks)).toEqual([0, 0, 0, 1, 2, 2, 3, 3, 3, 3, 3]);
    for (let rtt = 0; rtt < 500; rtt += 0.7) expect((headStartTicks(rtt) * 1000) / 30).toBeLessThanOrEqual(Math.min(100, rtt) + 1e-9);
    expect(MAX_HEAD_START_TICKS).toBe(3);
  });

  it("depends on nothing in the input: an ancient viewTick changes nothing", () => {
    const fire = (rtt: number | undefined, viewTick: number) => {
      const { room, send, events } = setup({ a: "sniper" });
      if (rtt !== undefined) room.rtt.set("a", rtt);
      room.runTicks(20);
      send("a", { actions: ACTION_FIRE, viewTick });
      room.runTick();
      return events().starts[0]!;
    };
    expect(fire(undefined, 0).headStart).toBe(0);
    expect(fire(70, 0)).toEqual(fire(70, 20));
    expect(fire(70, 0).headStart).toBe(2);
    expect(fire(60_000, 0).headStart).toBe(3);
  });
});

describe("guns in the room", () => {
  it("fire bullets that arrive later, take HP and credit the shooter; the target isn't rewound", () => {
    const { room, get, send, aimAt, approach, distance, events } = setup({ a: "pistol", t: "smg" });
    approach("a", "t", 250);
    const firedAt = room.state.serverTick + 1;
    send("a", { actions: ACTION_FIRE, aim: aimAt("a", "t") });
    room.runTick();
    expect(get("t").state.hp).toBe(MAX_HP);
    let ticks = 0;
    while (bulletDistance(GUNS.pistol, ticks) < distance("a", "t") - 20) ticks++;
    room.runTicks(ticks - 1);
    expect(get("t").state.hp).toBe(MAX_HP);
    room.runTick();
    expect(get("t").state.hp).toBe(MAX_HP - GUNS.pistol.damage);
    expect(events()).toMatchObject({ starts: [{ id: 1, shooterId: "a", weapon: "pistol", tick: firedAt, headStart: 0 }], ends: [{ id: 1, reason: "hit", targetId: "t", tick: firedAt + ticks }] });
  });

  it("are stopped by a laser player's shield, while a gun player has none but can dash (R80-07-00)", () => {
    const { room, get, send, aimAt, approach, events } = setup({ a: "pistol", t: "laser" });
    approach("a", "t", 150);
    send("a", { actions: ACTION_FIRE, aim: aimAt("a", "t") });
    room.runTick();
    send("t", { actions: ACTION_SHIELD });
    room.runTicks(10);
    expect(get("t").state.hp).toBe(MAX_HP);
    expect(events().ends).toMatchObject([{ reason: "blocked", targetId: "t" }]);

    send("a", { actions: ACTION_SHIELD | ACTION_DASH });
    expect(countsDuring(() => room.runTick()).cooldown).toBe(1);
    expect(get("a").state).toMatchObject({ shieldUntil: 0, shieldReadyAt: 0, dashTicksLeft: 4 });
    // The laser hits a gun player as ever.
    send("t", { actions: ACTION_FIRE, aim: aimAt("t", "a"), viewTick: room.state.serverTick + 1 });
    room.runTick();
    expect(get("a").state.hp).toBe(MAX_HP - LASER_DAMAGE);
  });

  it("fire no faster, and no more, than the weapon allows, whatever a client sends (R80-06-00)", () => {
    const { room, get, send, events } = setup({ a: "smg" });
    room.removeOnKick = false;
    const { magazine, fireIntervalTicks, reloadTicks } = GUNS.smg;
    const ticks = magazine * fireIntervalTicks + reloadTicks;
    room.runTicks(10); // credits for 2 inputs in one tick
    const counts = countsDuring(() => {
      for (let i = 0; i < ticks; i++) {
        send("a", { actions: ACTION_FIRE });
        send("a", { actions: ACTION_FIRE });
        room.runTick();
      }
    });
    const fired = events().starts;
    // The last round starts the reload, which is over before the end: the next magazine has just begun.
    expect(fired.length).toBeGreaterThanOrEqual(magazine);
    expect(fired.length).toBeLessThanOrEqual(magazine + 2);
    const at = fired.map((b) => b.tick);
    expect(at.slice(1).every((tick, i) => tick - at[i]! >= fireIntervalTicks)).toBe(true);
    expect(at[magazine]! - at[magazine - 1]!).toBe(reloadTicks);
    expect(counts.cooldown).toBeGreaterThan(ticks / 2);
    expect(get("a").state.ammo).toBeLessThan(magazine);
  });

  it("ignores a laser player's RELOAD (R85-03-00)", () => {
    const { room, get, send } = setup({ a: "laser" });
    send("a", { actions: ACTION_RELOAD });
    expect(countsDuring(() => room.runTick()).cooldown).toBe(0);
    expect(get("a").state).toMatchObject({ ammo: 0, reloadUntil: 0, fireReadyAt: 0 });
  });
});

describe("what clients are told about bullets (R80-09-00)", () => {
  it("is one start and one end for each, the start first, and nothing in between", () => {
    const { room, send, events } = setup({ a: "shotgun", b: "smg", c: "pistol" });
    room.rtt.set("a", 200);
    for (let i = 0; i < 120; i++) {
      for (const [n, id] of ["a", "b", "c"].entries()) send(id, { actions: ACTION_FIRE, aim: (i / 20 + n) % Math.PI });
      room.runTick();
    }
    room.runTicks(60);
    const { starts, ends } = events();
    expect(starts.length).toBeGreaterThan(60);
    expect(new Set(starts.map((b) => b.id)).size).toBe(starts.length);
    expect(ends.map((e) => e.id).sort((x, y) => x - y)).toEqual(starts.map((b) => b.id));
    for (const end of ends) {
      const start = starts.find((b) => b.id === end.id)!;
      expect(end.tick).toBeGreaterThanOrEqual(start.tick);
      // What a client works out from the start alone reaches the place where the server ends it.
      const flown = Math.hypot(end.x - start.x, end.y - start.y);
      expect(flown).toBeLessThanOrEqual(bulletDistance(GUNS[start.weapon], end.tick - start.tick + start.headStart) + 1e-6);
      expect(flown).toBeGreaterThanOrEqual(bulletDistance(GUNS[start.weapon], end.tick - start.tick - 1) - 1e-6);
    }
    const seen = new Set<number>();
    for (const [type, message] of room.sent) {
      for (const { id } of message as Array<{ id: number }>) {
        if (type === BULLET_START_MESSAGE) seen.add(id);
        else expect(seen.has(id)).toBe(true);
      }
    }
    expect(JSON.stringify(room.state.toJSON())).not.toContain("bullet");
  });

  it("is sent again to a player who comes back: the bullets still in flight, and to nobody else (R85-09-00)", () => {
    const { room, get, send, events } = setup({ a: "sniper", b: "pistol" });
    room.allowReconnection = (() => new Promise(() => undefined)) as unknown as typeof room.allowReconnection;
    room.onDrop(get("b").client);
    const { x, y } = get("a").state;
    send("a", { actions: ACTION_FIRE, aim: Math.atan2(450 - y, (x < 800 ? 1600 : 0) - x) });
    room.runTicks(3);
    const broadcasts = room.sent.length;
    room.onReconnect(get("b").client);
    expect(get("b").received.filter(([type]) => type === BULLET_START_MESSAGE)).toEqual([[BULLET_START_MESSAGE, events().starts]]);
    expect(events().starts).toHaveLength(1);
    expect(room.sent).toHaveLength(broadcasts);

    room.runTicks(60); // it has ended
    room.onDrop(get("b").client);
    room.onReconnect(get("b").client);
    expect(get("b").received.filter(([type]) => type === BULLET_START_MESSAGE)).toHaveLength(1);
  });

  it("ends every bullet with the match, and lets one fly on after its shooter has left (R85-07-00, R85-10-00)", () => {
    const { room, get, send, events } = setup({ a: "sniper", b: "sniper", c: "laser" }, { match: true });
    const aim = (id: string) => (get(id).state.x < 800 ? 0 : Math.PI);
    for (const id of ["a", "b"]) send(id, { actions: ACTION_FIRE, aim: aim(id) });
    room.runTick();
    const flying = events().starts.length - events().ends.length;
    expect(flying).toBe(2);
    room.onLeave(get("a").client);
    room.runTick();
    expect(events().ends).toEqual([]);
    room.onLeave(get("b").client); // c is the last one, so the match is over
    room.runTick();
    expect(room.state.phase).toBe("ended");
    expect(events().ends.map((e) => e.reason)).toEqual(["match_end", "match_end"]);
  });
});

describe("performance with 8 SMGs (R40-01-00)", () => {
  it("keeps a tick far below the tick interval", () => {
    const ids = Array.from({ length: 8 }, (_, i) => `p${i}`);
    const { room, send } = setup(Object.fromEntries(ids.map((id) => [id, "smg"])));
    const times: number[] = [];
    for (let i = 0; i < 600; i++) {
      for (const [n, id] of ids.entries()) send(id, { actions: ACTION_FIRE, aim: ((i / 30 + n) % 6) - 3, move: { x: i % 40 < 20 ? 1 : -1, y: 0 } });
      const from = performance.now();
      room.runTick();
      times.push(performance.now() - from);
    }
    times.sort((x, y) => x - y);
    expect(times[Math.floor(times.length * 0.95)]).toBeLessThan(1000 / 30 / 4);
  });
});
