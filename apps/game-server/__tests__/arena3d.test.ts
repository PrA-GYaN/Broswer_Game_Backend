/** The room of the 3D mode without a network or a clock (S8-T08 to S8-T11). */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Client } from "@colyseus/core";
import type { MatchResult } from "@arena/db";
import { ARENA_3D, CITADEL, DOOR_COOLDOWN_TICKS, EYE_HEIGHT, GUNS_3D, JUMP_SPEED, MAPS_3D, MAX_HP, PLAYER_SPEED, type Map3d } from "@pragyan0000/arena-game-core";
import {
  Action,
  Action3d,
  FPS_MODE,
  INPUT_MESSAGE,
  MAP_3D_IDS,
  MATCH_SUMMARY_MESSAGE,
  SHOTS_MESSAGE,
  arena3dStateSchema,
  matchSummarySchema,
  shots3dMsgSchema,
  type Input3dMsg,
  type MatchPhase,
  type Weapon,
} from "@pragyan0000/arena-protocol";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger, setRootLogger } from "../src/logger.js";
import { setResultSink } from "../src/results/sink.js";
import { Arena3dRoom } from "../src/rooms/Arena3dRoom.js";
import { PrivateArena3dRoom } from "../src/rooms/PrivateArena3dRoom.js";
import { playable, saveWays, savedWays } from "../src/rooms/maps3d.js";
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

  /** Rooms draw their map; a test says which. */
  map: Map3d = ARENA_3D;

  static start(bots = false, map = ARENA_3D): Simulated3dRoom {
    const room = new Simulated3dRoom();
    room.map = map;
    void room.onCreate({ mode: FPS_MODE });
    room.state.botsEnabled = bots;
    return room;
  }
  protected override pickMap(): Map3d {
    return this.map;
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
  /** The shots sent so far, all of them valid messages. */
  shotsOf(id: string) {
    return this.sent.filter(([type]) => type === SHOTS_MESSAGE).flatMap(([, message]) => shots3dMsgSchema.parse(message)).filter((shot) => shot.shooterId === id);
  }
  /** Puts a player somewhere, which nothing a client sends can do. */
  place(id: string, at: { x: number; y?: number; z: number }): void {
    this.sim = { ...this.sim, players: this.sim.players.map((p) => (p.id === id ? { ...p, y: 1 / 32, ...at } : p)) };
  }
  /** The room's seed is random, so a pickup can lie anywhere, also where it heals or reloads somebody in the middle of a test. */
  removePickups(): void {
    this.sim = { ...this.sim, match: { ...this.sim.match!, pickups: [], respawns: [] } };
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
      send: (extra: Partial<Input3dMsg> | Record<string, unknown> = {}) => this.messages[INPUT_MESSAGE](client, { seq: ++seq, move: { x: 0, z: 0 }, yaw: 0, pitch: 0, actions: 0, viewTick: self.state.serverTick + 1, ...extra }),
    };
    function room3d(_: Client) {
      return self;
    }
  }
}
// `join` reads the state through the room it was called on.
let self: Simulated3dRoom;

/** Two humans in a running match, 200 apart on open ground. */
function duel(weapon: Weapon = "pistol", map = ARENA_3D) {
  const room = (self = Simulated3dRoom.start(false, map));
  const [a, b] = [room.join("a", weapon), room.join("b", weapon)];
  room.runUntil("playing");
  room.place("a", { x: 100, z: 1150 });
  room.place("b", { x: 300, z: 1150 });
  room.removePickups();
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
  it("tells everybody in one message where each pellet ended, in the tick of the shot, and takes HP", () => {
    const { room, a, b } = duel("pistol");
    a.send({ pitch: -0.15, actions: Action3d.FIRE });
    room.runTicks();
    expect(room.sent.filter(([type]) => type === SHOTS_MESSAGE)).toHaveLength(1);
    const [shot] = room.shotsOf("a");
    expect(shot).toMatchObject({ id: 1, tick: room.state.serverTick, weapon: "pistol", from: { x: 100, z: 1150 }, ends: [{ hit: "player", targetId: "b", part: "body", through: null }] });
    expect(shot!.from.y).toBeCloseTo(EYE_HEIGHT, 0);
    expect(b.state.hp).toBe(MAX_HP - 26);
    expect(a.state.ammo).toBe(GUNS_3D.pistol.magazine - 1);
    room.runTicks(5);
    expect(room.sent.filter(([type]) => type === SHOTS_MESSAGE)).toHaveLength(1);
  });

  it("goes along the aim of the input that fired, also when another one follows in the same tick", () => {
    const { room, a, b } = duel("pistol");
    room.runTicks(3);
    a.send({ yaw: 0, pitch: -0.15, actions: Action3d.FIRE });
    a.send({ yaw: 3 });
    room.runTicks();
    expect(b.state.hp).toBeLessThan(MAX_HP);
    expect(a.state.yaw).toBe(3);
  });

  /** `b` has run along z for 20 ticks. Fires at where they were `ago` ticks before the shot, saying so or something else. */
  function atRunner(ago: number, viewTick: (shotTick: number) => number, rtt: number | undefined) {
    const { room, a, b } = duel("pistol");
    if (rtt !== undefined) room.rtt.set("a", rtt);
    room.place("b", { x: 340, z: 1150 }); // clear of the crate
    const seen = new Map<number, number>();
    for (let t = 0; t < 20; t++) {
      b.send({ move: { x: 0, z: -1 } });
      room.runTicks();
      seen.set(room.state.serverTick, b.state.z);
    }
    const shotTick = room.state.serverTick + 1;
    b.send({ move: { x: 0, z: -1 } });
    a.send({ yaw: Math.atan2(seen.get(shotTick - ago)! - 1150, 240), pitch: -0.09, actions: Action3d.FIRE, viewTick: viewTick(shotTick) });
    room.runTicks();
    expect(room.kicks).toEqual([]);
    return b.state.hp < MAX_HP;
  }

  it("hits a runner where the shooter saw them at 150 ms RTT, and not where they are now (S10 AC3)", () => {
    // 75 ms on the way and 100 ms of interpolation are 5 ticks; with the way back 7.
    for (const ago of [5, 7]) {
      expect(atRunner(ago, (tick) => tick - ago, 150)).toBe(true);
      expect(atRunner(ago, (tick) => tick, 150)).toBe(false);
    }
  });

  it("cuts a viewTick beyond the limit back to it (S10 AC3)", () => {
    // 9 ticks at 150 ms, and 5 before the first pong.
    for (const [rtt, limit] of [[150, 9], [undefined, 5]] as const) {
      expect(atRunner(limit, () => 0, rtt)).toBe(true);
      expect(atRunner(limit + 3, () => 0, rtt)).toBe(false);
      expect(atRunner(limit + 3, (tick) => tick - limit - 3, rtt)).toBe(false);
    }
    // From the future: now.
    expect(atRunner(5, () => 0xffffffff, 150)).toBe(false);
  });
});

describe("maps (S10-T04)", () => {
  it("are drawn by the server, any of them, whatever a client asks for", () => {
    class Drawing extends Arena3dRoom {
      draw = () => this.pickMap({ map: "citadel-01" }).id;
    }
    const room = new Drawing();
    const drawn = Array.from({ length: 400 }, room.draw);
    for (const { id } of MAPS_3D) expect(drawn.filter((d) => d === id).length).toBeGreaterThan(400 / MAPS_3D.length / 2);
    expect(MAP_3D_IDS).toEqual(MAPS_3D.map(({ id }) => id));
  });

  it("are picked by the host of a private room, or else drawn", () => {
    class Hosting extends PrivateArena3dRoom {
      picked = (options: unknown) => this.pickMap(options).id;
    }
    const room = new Hosting();
    for (const { id } of MAPS_3D) expect(new Set(Array.from({ length: 50 }, () => room.picked({ map: id })))).toEqual(new Set([id]));
    expect(new Set(Array.from({ length: 100 }, () => room.picked({}))).size).toBe(MAPS_3D.length);
  });

  it("have the bots' ways worked out by the build", () => {
    const dir = mkdtempSync(join(tmpdir(), "nav-"));
    const url = pathToFileURL(`${dir}/`);
    expect(savedWays(CITADEL, url)).toBeUndefined();
    saveWays(url);
    for (const map of MAPS_3D) expect(savedWays(map, url)).toEqual(playable(map).nav.data());
    rmSync(dir, { recursive: true });
  }, 30_000); // seconds of work on a busy computer
});

describe("the doors of a room (S10-T05)", () => {
  const [door] = CITADEL.doors;
  function atDoor() {
    const players = duel("pistol", CITADEL);
    players.room.place("a", { x: 830, z: 970 });
    players.room.place("b", { x: 960, z: 970 });
    players.room.runTicks();
    return players;
  }
  const doorOf = (room: Simulated3dRoom) => room.state.doors.get(door!.id)!;

  it("are in the state, and one press closes one for everybody", () => {
    const { room, a, b } = atDoor();
    expect([...room.state.doors.keys()]).toEqual(CITADEL.doors.map(({ id }) => id));
    a.send({ actions: Action3d.USE });
    room.runTicks();
    expect(doorOf(room)).toMatchObject({ open: false, changedAt: room.state.serverTick });
    a.send({ pitch: -0.25, actions: Action3d.FIRE });
    room.runTicks();
    expect(room.shotsOf("a")[0]!.ends).toMatchObject([{ hit: "solid", targetId: null }]);
    expect(b.state.hp).toBe(MAX_HP);
  });

  it("are rewound with the players: a shot still passes the door that was open for the shooter", () => {
    const { room, a, b } = atDoor();
    room.rtt.set("a", 150);
    room.runTicks(5);
    b.send({ actions: Action3d.USE });
    room.runTicks(2);
    expect(doorOf(room).open).toBe(false);
    a.send({ pitch: -0.25, actions: Action3d.FIRE, viewTick: room.state.serverTick - 4 });
    room.runTicks();
    expect(b.state.hp).toBeLessThan(MAX_HP);
  });

  it("can't be used from afar, nor flicker when the switch is held", () => {
    const { room, a } = atDoor();
    room.place("a", { x: 600, z: 970 });
    a.send({ actions: Action3d.USE });
    room.runTicks();
    expect(doorOf(room).open).toBe(true);
    room.place("a", { x: 830, z: 970 });
    let changes = 0;
    for (let t = 0; t < 3 * DOOR_COOLDOWN_TICKS; t++) {
      const { open } = doorOf(room);
      a.send({ actions: Action3d.USE });
      room.runTicks();
      if (doorOf(room).open !== open) changes++;
    }
    expect(changes).toBe(3);
    expect(room.kicks).toEqual([]);
  });
});

/** What a changed client could try (S9-T03, SEC-02). It only ever sends valid messages: the invalid ones are above. */
describe("a cheating client gains nothing", () => {
  const shotsOf = (room: Simulated3dRoom, id: string) => room.shotsOf(id);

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
    const at = [...new Set(fired.map((shot) => shot.tick))];
    expect(fired).toHaveLength(at.length);
    for (const shot of fired) expect(shot.ends).toHaveLength(pellets);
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

  it("by asking for the scope only when it shoots: it has to be held", () => {
    const { room, a } = duel("sniper");
    for (let t = 0; t < 20; t++) {
      a.send({ actions: t % 2 === 0 ? Action3d.SCOPE : 0 });
      room.runTicks();
      expect(a.state.scopedSince).toBe(t % 2 === 0 ? room.state.serverTick : 0);
    }
    const from = room.state.serverTick + 1;
    for (let t = 0; t < 10; t++) {
      a.send({ move: { x: 0, z: -1 }, actions: Action3d.SCOPE });
      room.runTicks();
    }
    expect(a.state.scopedSince).toBe(from);
    // And it slows them.
    expect(1150 - a.state.z).toBeCloseTo(10 * PLAYER_SPEED * GUNS_3D.sniper.scope!.speed, 6);
  });

  it("by stopping for a single tick to shoot: the gun is still unsteady", () => {
    const { room, a } = duel("pistol");
    a.send({ move: { x: 0, z: -1 } });
    room.runTicks();
    a.send({ actions: Action3d.FIRE });
    room.runTicks();
    expect(a.state.unrest).toBe(0.75);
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
    while (a.state.alive) {
      b.send({ yaw: Math.PI, pitch: -0.15, actions: Action3d.FIRE | Action3d.SCOPE });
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
  it("keeps the player, who falls to the ground, and moves on after the return", () => {
    const { room, a, b } = duel("sniper");
    room.allowReconnection = (() => new Promise(() => undefined)) as unknown as typeof room.allowReconnection;
    a.send({ actions: Action3d.JUMP });
    room.runTicks();
    room.onDrop(a.client);
    room.runTicks(40);
    expect(a.state).toMatchObject({ hp: MAX_HP, grounded: true, x: 100 });
    expect(a.state.y).toBeLessThan(1);

    b.send({ yaw: 0, pitch: 0.1, actions: Action3d.FIRE });
    room.runTicks();
    a.received.length = 0;
    room.onReconnect(a.client);
    // A shot is over at once, so there is nothing to catch up on.
    expect(a.received).toEqual([]);
    a.send({ move: { x: 0, z: 1 } });
    room.runTicks();
    expect(a.state.z).toBe(1150 + PLAYER_SPEED);
  });
});

describe("a whole match (S8 AC1)", () => {
  it.each([...MAPS_3D])("on $name is played by one human and five bots with all guns, ends by the rules, and is recorded under its own mode and map", { timeout: 30_000 }, (map) => {
    const room = (self = Simulated3dRoom.start(true, map));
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
    expect(summary).toMatchObject({ mode: FPS_MODE, mapId: map.id });
    expect(summary.participants).toHaveLength(6);
    expect(results).toMatchObject([{ id: summary.matchId, mode: FPS_MODE, map: map.id }]);
    const shots = room.sent.filter(([type]) => type === SHOTS_MESSAGE).flatMap(([, message]) => shots3dMsgSchema.parse(message));
    expect(shots.map(({ id }) => id)).toEqual(shots.map((_, i) => i + 1));
    expect(shots.length).toBeGreaterThan(20);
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
