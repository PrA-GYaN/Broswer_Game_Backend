/** The room of the 3D mode without a network or a clock (S8-T08 to S8-T11). */
import { EventEmitter } from "node:events";
import type { Client } from "@colyseus/core";
import type { MatchResult } from "@arena/db";
import { ARENA_3D, EYE_HEIGHT, GUNS_3D, JUMP_SPEED, MAX_HP, PLAYER_SPEED } from "@pragyan0000/arena-game-core";
import {
  Action,
  Action3d,
  BULLET_END_MESSAGE,
  BULLET_START_MESSAGE,
  FPS_MODE,
  INPUT_MESSAGE,
  MATCH_SUMMARY_MESSAGE,
  arena3dStateSchema,
  bulletEnd3dMsgSchema,
  bulletStart3dMsgSchema,
  matchSummarySchema,
  type Input3dMsg,
  type MatchPhase,
  type Weapon,
} from "@pragyan0000/arena-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger, setRootLogger } from "../src/logger.js";
import { setResultSink } from "../src/results/sink.js";
import { Arena3dRoom } from "../src/rooms/Arena3dRoom.js";
import type { KickReason } from "../src/rooms/ArenaRoom.js";
import { tickTimes3d } from "../src/stats/tickTimes.js";

setRootLogger(createLogger({ level: "silent" } as Parameters<typeof createLogger>[0], { write: () => undefined }));
const results: MatchResult[] = [];
setResultSink((result) => void results.push(result));
afterEach(() => void (results.length = 0));

class Simulated3dRoom extends Arena3dRoom {
  readonly kicks: KickReason[] = [];
  readonly sent: Array<[type: string, message: unknown]> = [];
  readonly rtt = new Map<string, number>();
  closed = false;

  static start(bots = false): Simulated3dRoom {
    const room = new Simulated3dRoom();
    void room.onCreate({ mode: FPS_MODE });
    room.state.botsEnabled = bots;
    return room;
  }
  override lock(): Promise<void> {
    return Promise.resolve();
  }
  override disconnect(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
  override setFixedTimestep(): void {}
  override smoothedRtt(id: string): number | undefined {
    return this.rtt.get(id);
  }
  override broadcast(type: unknown, message?: unknown): void {
    this.sent.push([String(type), message]);
  }
  protected override kick(client: Client, reason: KickReason): void {
    this.kicks.push(reason);
    super.kick(client, reason);
  }
  runTicks(count = 1): void {
    for (let i = 0; i < count; i++) this.tick();
  }
  runUntil(phase: MatchPhase, limit = 6_000): void {
    for (let n = 0; this.state.phase !== phase; n++) {
      if (n > limit) throw new Error(`still ${this.state.phase}`);
      this.tick();
    }
  }
  /** Puts a player somewhere, which nothing a client sends can do. */
  place(id: string, at: { x: number; y?: number; z: number }): void {
    this.sim = { ...this.sim, players: this.sim.players.map((p) => (p.id === id ? { ...p, y: 1 / 32, ...at } : p)) };
  }
  join(sessionId: string, weapon?: Weapon) {
    const ref = Object.assign(new EventEmitter(), { readyState: 3, terminate: () => undefined });
    const received: Array<[string, unknown]> = [];
    const client = { sessionId, ref, auth: { userId: `user-${sessionId}`, name: sessionId }, state: 1, reconnectionToken: "", leave: () => undefined, send: (type: string, message: unknown) => void received.push([type, message]) } as unknown as Client;
    this.onJoin(client, { weapon });
    let seq = 0;
    return {
      client,
      received,
      get state() {
        return room3d(client).state.players.get(sessionId)!;
      },
      send: (extra: Partial<Input3dMsg> | Record<string, unknown> = {}) => this.messages[INPUT_MESSAGE](client, { seq: ++seq, move: { x: 0, z: 0 }, yaw: 0, pitch: 0, actions: 0, ...extra }),
    };
    function room3d(_: Client) {
      return self;
    }
  }
}
// `join` reads the state through the room it was called on.
let self: Simulated3dRoom;

/** Two humans in a running match, 200 apart on open ground. */
function duel(weapon: Weapon = "pistol") {
  const room = (self = Simulated3dRoom.start());
  const [a, b] = [room.join("a", weapon), room.join("b", weapon)];
  room.runUntil("playing");
  room.place("a", { x: 100, z: 1150 });
  room.place("b", { x: 300, z: 1150 });
  return { room, a, b };
}

describe("joining", () => {
  it("gives a pistol for no choice, any gun that is asked for, and refuses the laser", () => {
    const room = (self = Simulated3dRoom.start());
    expect(room.join("a").state.weapon).toBe("pistol");
    expect(room.join("b", "sniper").state).toMatchObject({ weapon: "sniper", hp: MAX_HP, ammo: GUNS_3D.sniper.magazine });
    expect(() => room.join("c", "laser")).toThrow("Invalid join options: weapon");
  });

  it("only makes rooms of this mode", () => {
    for (const mode of ["ffa", "duel", undefined]) expect(() => new Simulated3dRoom().onCreate({ mode })).toThrow("mode");
  });
});

describe("inputs", () => {
  it("move a player, jump and turn, and are acknowledged", () => {
    const { room, a } = duel();
    a.send({ move: { x: 0, z: 1 }, yaw: 1, pitch: 0.5, actions: Action3d.JUMP });
    room.runTicks();
    expect(a.state).toMatchObject({ x: 100, z: 1150 + PLAYER_SPEED, yaw: 1, pitch: 0.5, grounded: false, vy: JUMP_SPEED - 1, lastProcessedSeq: 1 });
  });

  it("can't make anybody faster than one input per tick", () => {
    const { room, a } = duel();
    room.runTicks(30);
    const { x } = a.state;
    for (let i = 0; i < 50; i++) {
      for (let n = 0; n < 3; n++) a.send({ move: { x: 0, z: -1 } });
      if (room.kicks.length > 0) break;
      room.runTicks();
    }
    expect(a.state.x).toBe(x);
    // 50 ticks and at most 6 saved ones.
    expect(1150 - a.state.z).toBeLessThanOrEqual(56 * PLAYER_SPEED + 1e-6);
  });

  it.each([
    ["a dash", { actions: Action.DASH }],
    ["a shield", { actions: Action.SHIELD }],
    ["an impossible aim", { pitch: 2 }],
    ["a position", { x: 5 }],
    ["Classic's input", { move: { x: 1, y: 0 }, aim: 0, viewTick: 0 }],
  ])("with %s cost a player their place (S8 AC4)", (_, bad) => {
    const { room, a } = duel();
    a.send(bad);
    expect(room.kicks).toEqual(["schema"]);
    expect(room.state.players.has("a")).toBe(false);
  });
});

describe("shooting", () => {
  it("tells everybody once where a bullet starts and once where it ends, and takes HP", () => {
    const { room, a, b } = duel("sniper");
    a.send({ yaw: 0, pitch: -0.15, actions: Action3d.FIRE });
    room.runTicks(6);
    const starts = room.sent.filter(([type]) => type === BULLET_START_MESSAGE).map(([, m]) => bulletStart3dMsgSchema.parse(m));
    const ends = room.sent.filter(([type]) => type === BULLET_END_MESSAGE).map(([, m]) => bulletEnd3dMsgSchema.parse(m));
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject([{ id: 1, shooterId: "a", weapon: "sniper", x: 100, z: 1150, headStart: 0 }]);
    expect(starts[0]![0]!.y).toBeCloseTo(EYE_HEIGHT, 0);
    expect(ends).toMatchObject([[{ id: 1, reason: "hit", targetId: "b" }]]);
    expect(b.state.hp).toBe(MAX_HP - GUNS_3D.sniper.closeDamage);
    expect(a.state.ammo).toBe(GUNS_3D.sniper.magazine - 1);
  });

  it("gives the head start of the measured delay, at most 3 ticks (S8-T09)", () => {
    for (const [rtt, headStart] of [[70, 2], [400, 3]] as const) {
      const { room, a } = duel("sniper");
      room.rtt.set("a", rtt);
      a.send({ yaw: 2, actions: Action3d.FIRE });
      room.runTicks();
      expect(room.sent.find(([type]) => type === BULLET_START_MESSAGE)![1]).toMatchObject([{ headStart }]);
    }
  });

  it("goes along the aim of the input that fired, also when another one follows in the same tick", () => {
    const { room, a } = duel("sniper");
    room.runTicks(3);
    a.send({ yaw: 0, actions: Action3d.FIRE });
    a.send({ yaw: 3 });
    room.runTicks();
    const [, start] = room.sent.find(([type]) => type === BULLET_START_MESSAGE)!;
    expect(bulletStart3dMsgSchema.parse(start)[0]!.vx).toBeGreaterThan(70);
    expect(a.state.yaw).toBe(3);
  });
});

/** What a changed client could try (S9-T03, SEC-02). It only ever sends valid messages: the invalid ones are above. */
describe("a cheating client gains nothing", () => {
  /** The ids of a player's bullets, with the tick each was fired in. */
  const shotsOf = (room: Simulated3dRoom, id: string) =>
    room.sent.filter(([type]) => type === BULLET_START_MESSAGE).flatMap(([, message]) => bulletStart3dMsgSchema.parse(message)).filter((b) => b.shooterId === id);

  it("by jumping in the air: holding JUMP takes it no higher than one jump, and two inputs per tick don't either", () => {
    const highest = (perTick: number) => {
      const { room, a } = duel();
      let [top, takeOffs, grounded] = [0, 0, true];
      for (let t = 0; t < 120 && room.kicks.length === 0; t++) {
        // Saved credits allow a second input now and then, and no more.
        for (let n = 0; n < (t % 20 === 0 ? perTick : 1); n++) a.send({ actions: Action3d.JUMP });
        room.runTicks();
        top = Math.max(top, a.state.y);
        if (grounded && !a.state.grounded) takeOffs++;
        grounded = a.state.grounded;
      }
      expect(room.kicks).toEqual([]);
      return { top, takeOffs };
    };
    const honest = highest(1);
    expect(honest.top).toBeLessThan(56);
    expect(honest.takeOffs).toBeGreaterThan(2);
    expect(highest(2).top).toBeLessThan(56);
  });

  it("by leaving inputs out in the air: it can't hover", () => {
    const { room, a } = duel();
    a.send({ actions: Action3d.JUMP });
    room.runTicks();
    let ticks = 0;
    while (!a.state.grounded) {
      // One input now and then, to make up for some of the ticks it held still.
      if (ticks % 5 === 0) a.send();
      room.runTicks();
      if (++ticks > 60) throw new Error(`still at ${a.state.y}`);
    }
    // An honest jump lasts 21 ticks.
    expect(ticks).toBeLessThanOrEqual(21 + 6);
  });

  it.each(["pistol", "smg", "shotgun", "sniper"] as const)("by asking the %s to fire in every input, two per tick: fire rate, ammo and reload hold", (weapon) => {
    const { fireIntervalTicks, magazine, reloadTicks, pellets } = GUNS_3D[weapon];
    // The sniper reloads faster than it fires.
    const pause = Math.max(reloadTicks, fireIntervalTicks);
    const { room, a } = duel(weapon);
    room.place("b", { x: 1500, z: 60 });
    const ticks = 2 * (fireIntervalTicks * (magazine - 1) + pause) + 1;
    for (let t = 0; t < ticks; t++) {
      a.send({ yaw: 2, pitch: 1.2, actions: Action3d.FIRE });
      if (t % 10 === 0) a.send({ yaw: 2, pitch: 1.2, actions: Action3d.FIRE });
      room.runTicks();
    }
    const fired = shotsOf(room, "a");
    const at = [...new Set(fired.map((b) => b.tick))];
    expect(fired).toHaveLength(at.length * pellets);
    // Two full magazines with one reload between them, and the first shot after the second reload.
    expect(at).toHaveLength(2 * magazine + 1);
    at.slice(1).forEach((tick, i) => expect(tick - at[i]!).toBeGreaterThanOrEqual((i + 1) % magazine === 0 ? pause : fireIntervalTicks));
    expect(room.kicks).toEqual([]);
  });

  it("by asking to reload again and again: that makes it no faster, and it can't fire meanwhile", () => {
    const { room, a } = duel("pistol");
    a.send({ yaw: 2, pitch: 1.2, actions: Action3d.FIRE });
    room.runTicks();
    a.send({ actions: Action3d.RELOAD });
    room.runTicks();
    const until = a.state.reloadUntil;
    expect(until - room.state.serverTick).toBe(GUNS_3D.pistol.reloadTicks);
    while (room.state.serverTick < until - 1) {
      a.send({ yaw: 2, pitch: 1.2, actions: Action3d.RELOAD | Action3d.FIRE });
      room.runTicks();
      expect(a.state.reloadUntil).toBe(until);
    }
    expect(shotsOf(room, "a")).toHaveLength(1);
  });

  it("by repeating or going back in seq: an input counts once", () => {
    const { room, a } = duel();
    for (let t = 0; t < 5; t++) {
      a.send({ seq: 1, move: { x: 0, z: -1 } });
      room.runTicks();
    }
    expect(a.state.z).toBe(1150 - PLAYER_SPEED);
    expect(a.state.lastProcessedSeq).toBe(1);
  });

  it("by walking into the walls: it stays in the map, outside everything solid", () => {
    const { room, a } = duel();
    // West from x = 100, along the outer wall, with every input turned a little.
    for (let t = 0; t < 200; t++) {
      a.send({ move: { x: -1, z: Math.sin(t) }, actions: Action3d.JUMP });
      room.runTicks();
      expect(a.state.x).toBeGreaterThanOrEqual(20 - 1e-6);
    }
  });

  it("once it is dead: it can't move, turn or shoot", () => {
    const { room, a, b } = duel("sniper");
    room.state.botsEnabled = false;
    b.send({ yaw: Math.PI, pitch: -0.15, actions: Action3d.FIRE });
    room.runTicks(6);
    expect(a.state.hp).toBeLessThan(MAX_HP);
    while (a.state.alive) {
      b.send({ yaw: Math.PI, pitch: -0.15, actions: Action3d.FIRE });
      room.runTicks();
    }
    const { x, z, yaw } = a.state;
    const shots = shotsOf(room, "a").length;
    for (let t = 0; t < 10; t++) {
      a.send({ move: { x: 1, z: 0 }, yaw: 2, actions: Action3d.FIRE | Action3d.JUMP });
      room.runTicks();
    }
    expect(a.state).toMatchObject({ x, z, yaw, alive: false });
    expect(shotsOf(room, "a")).toHaveLength(shots);
  });
});

describe("a lost connection (S8-T09)", () => {
  it("keeps the player, who falls to the ground, and on return gets the bullets in flight once more", () => {
    const { room, a, b } = duel("sniper");
    room.allowReconnection = (() => new Promise(() => undefined)) as unknown as typeof room.allowReconnection;
    a.send({ actions: Action3d.JUMP });
    room.runTicks();
    room.onDrop(a.client);
    room.runTicks(40);
    expect(a.state).toMatchObject({ hp: MAX_HP, grounded: true, x: 100 });
    expect(a.state.y).toBeLessThan(1);

    b.send({ yaw: 0, pitch: 0.1, actions: Action3d.FIRE });
    room.runTicks(3);
    a.received.length = 0;
    room.onReconnect(a.client);
    const [[type, message]] = a.received as [[string, unknown]];
    expect(type).toBe(BULLET_START_MESSAGE);
    const [bullet] = bulletStart3dMsgSchema.parse(message);
    expect(bullet).toMatchObject({ id: 1, shooterId: "b", tick: room.state.serverTick, headStart: 0 });
    expect(bullet!.x).toBeGreaterThan(400);
    a.send({ move: { x: 0, z: 1 } });
    room.runTicks();
    expect(a.state.z).toBe(1150 + PLAYER_SPEED);
  });
});

describe("a whole match (S8 AC1)", () => {
  it("is played by one human and five bots with all guns, ends by the rules, and is recorded under its own mode", { timeout: 30_000 }, () => {
    const room = (self = Simulated3dRoom.start(true));
    room.join("a", "smg");
    const timed = tickTimes3d.summary().ticks;
    room.runUntil("playing");
    const bots = [...room.state.players.values()].filter((p) => p.bot);
    expect(bots).toHaveLength(5);
    expect(new Set(bots.map((p) => p.weapon)).size).toBe(4);
    expect(room.state.zone.radius).toBeGreaterThan(1_000);
    expect(room.state.pickups.size).toBe(5);
    while (room.state.phase === "playing") {
      room.runTicks();
      if (room.state.serverTick % 50 === 0) arena3dStateSchema.parse(room.state.toJSON());
    }
    expect(room.kicks).toEqual([]);
    expect(tickTimes3d.summary().ticks).toBeGreaterThan(timed + 100);

    const summary = matchSummarySchema.parse(room.sent.find(([type]) => type === MATCH_SUMMARY_MESSAGE)![1]);
    expect(summary).toMatchObject({ mode: FPS_MODE, mapId: ARENA_3D.id });
    expect(summary.participants).toHaveLength(6);
    expect(results).toMatchObject([{ id: summary.matchId, mode: FPS_MODE, map: ARENA_3D.id }]);
    // Every bullet that was announced has ended, once.
    const idsOf = (wanted: string) => room.sent.filter(([type]) => type === wanted).flatMap(([, m]) => (m as Array<{ id: number }>).map(({ id }) => id));
    expect(idsOf(BULLET_END_MESSAGE).sort((x, y) => x - y)).toEqual(idsOf(BULLET_START_MESSAGE));
    room.runUntil("disposed");
    expect(room.closed).toBe(true);
  });

  it("is recorded as abandoned when the only human leaves", () => {
    const room = (self = Simulated3dRoom.start(true));
    const a = room.join("a");
    room.runUntil("playing");
    room.runTicks(30);
    room.onLeave(a.client);
    room.onDispose();
    expect(results).toMatchObject([{ mode: FPS_MODE, endReason: "abandoned" }]);
  });
});
