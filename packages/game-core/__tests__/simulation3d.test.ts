/** The rules of the 3D mode (Sprint 8, second part): actions, damage, zone, pickups, scores, and the state as a whole. */
import { describe, expect, it } from "vitest";
import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_JUMP,
  ACTION_RELOAD,
  ACTION_SCOPE,
  ACTION_SHIELD,
  ACTION_USE,
  ARENA_3D,
  CITADEL,
  DOOR_COOLDOWN_TICKS,
  ELIMINATION_SCORE,
  EYE_HEIGHT,
  GUNS_3D,
  HEALTH_PICKUP_HP,
  LAST_STANDING_SCORE,
  MATCH_TICKS,
  MAX_AIR_DEBT,
  MAX_HP,
  PICKUP_RESPAWN_TICKS,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  ZONE_RADII_3D,
  ZONE_SHRINK_INTERVAL_TICKS,
  abandonMatch,
  addPlayer3d,
  advancePlayerWithActions3d,
  checkMatchEnd,
  createState3d,
  createWorld3d,
  damagePlayer3d,
  hashState3d,
  idleTick3d,
  isOutsideZone3d,
  nextRandom,
  nextZoneShrink3d,
  randomPickupPlace3d,
  removePlayer3d,
  shoot3d,
  spreadOf,
  standings,
  startMatch3d,
  stepWithActions3d,
  updateMatch3d,
  useDoor,
  zoneAt3d,
  type GameState3d,
  type GunId,
  type Pickup3d,
  type PlayerInput3d,
  type PlayerState3d,
  type RngState,
} from "../src/index.js";

const world = createWorld3d(ARENA_3D);
const GROUND = 1 / 32;
const input = (extra: Partial<PlayerInput3d> = {}): PlayerInput3d => ({ move: { x: 0, z: 0 }, yaw: 0, pitch: 0, actions: 0, ...extra });
const step = (state: GameState3d, inputs: Record<string, PlayerInput3d> = {}) => stepWithActions3d(world, state, new Map(Object.entries(inputs)));
const get = (state: GameState3d, id: string) => state.players.find((p) => p.id === id)!;
const change = (state: GameState3d, id: string, to: Partial<PlayerState3d>): GameState3d => ({ ...state, players: state.players.map((p) => (p.id === id ? { ...p, ...to } : p)) });

/** Players on the open ground in the south-west, 200 apart along x, all with the same gun. */
function arena(ids: readonly string[], weapon: GunId = "pistol"): GameState3d {
  let state = createState3d(7);
  for (const id of ids) state = addPlayer3d(world, state, id, weapon);
  ids.forEach((id, i) => (state = change(state, id, { x: 100 + 200 * i, y: GROUND, z: 950, yaw: 0 })));
  return state;
}
const match = (ids: readonly string[], weapon?: GunId): GameState3d => {
  const state = startMatch3d(world, arena(ids, weapon));
  return { ...state, match: { ...state.match!, pickups: [] } };
};

describe("players", () => {
  it("start with full health and magazine, sorted by id, as far from each other as the spawn points allow", () => {
    let state = createState3d(3);
    for (let i = 8; i > 0; i--) state = addPlayer3d(world, state, `p${i}`, "smg");
    expect(state.players.map((p) => p.id)).toEqual(["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"]);
    expect(new Set(state.players.map((p) => `${p.x} ${p.z}`)).size).toBe(8);
    expect(get(state, "p3")).toMatchObject({ hp: MAX_HP, alive: true, ammo: GUNS_3D.smg.magazine, grounded: true });
    const [a, b] = [get(state, "p8"), get(state, "p7")];
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeGreaterThan(1000);
    expect(addPlayer3d(world, state, "p1", "sniper")).toBe(state);
  });

  it("can be removed, which eliminates them during a match", () => {
    const state = match(["a", "b", "c"]);
    expect(removePlayer3d(state, "nobody")).toBe(state);
    const left = removePlayer3d(state, "a");
    expect(left.players.map((p) => p.id)).toEqual(["b", "c"]);
    expect(standings(left).find((s) => s.id === "a")).toMatchObject({ deaths: 1 });
  });
});

describe("a tick", () => {
  it("moves those with an input, and leaves the others where they are", () => {
    const { state } = step(arena(["a", "b"]), { a: input({ move: { x: 0, z: 1 } }) });
    expect(state.tick).toBe(1);
    expect(get(state, "a")).toMatchObject({ x: 100, z: 950 + PLAYER_SPEED });
    expect(get(state, "b")).toMatchObject({ x: 300, z: 950, vx: 0, vz: 0 });
    expect(stepWithActions3d(world, arena(["a"])).actions.size).toBe(0);
  });

  it("applies a second input of one player without time passing for the others", () => {
    const { state } = step(arena(["a", "b"]), { a: input({ move: { x: 1, z: 0 } }) });
    const next = advancePlayerWithActions3d(world, state, "a", input({ move: { x: 1, z: 0 } }));
    expect(next.state.tick).toBe(state.tick);
    expect(get(next.state, "a").x).toBe(100 + 2 * PLAYER_SPEED);
    expect(get(next.state, "b")).toEqual(get(state, "b"));
    expect(advancePlayerWithActions3d(world, state, "nobody", input())).toEqual({ state, actions: new Map() });
  });

  it("holds a player in the air for a late input, but not for long, however the inputs are spread", () => {
    const jumped = step(arena(["a"]), { a: input({ actions: ACTION_JUMP }) }).state;
    const height = get(jumped, "a").y;
    let state = jumped;
    for (let i = 0; i < MAX_AIR_DEBT; i++) state = step(state).state;
    expect(get(state, "a")).toMatchObject({ y: height, airDebt: MAX_AIR_DEBT });
    // Made up for with a second input per tick, so that it could be used again.
    const caughtUp = advancePlayerWithActions3d(world, step(state, { a: input() }).state, "a", input()).state;
    expect(get(caughtUp, "a").airDebt).toBe(MAX_AIR_DEBT - 1);
    // No input, or one now and then: they come down about as fast as anybody else (21 ticks), and owe nothing on the ground.
    for (const every of [Infinity, 4]) {
      let falling = jumped;
      let ticks = 0;
      while (!get(falling, "a").grounded) falling = step(falling, ++ticks % every === 0 ? { a: input() } : {}).state;
      expect(ticks).toBeLessThanOrEqual(21 + MAX_AIR_DEBT);
      if (every === 4) expect(get(step(falling, { a: input() }).state, "a").airDebt).toBe(0);
    }
  });

  it("passes without anything happening once the match is over", () => {
    const state = change(arena(["a"]), "a", { vx: 3, vz: 4, y: 50, grounded: false });
    expect(idleTick3d(state)).toMatchObject({ tick: 1, rng: state.rng, players: [{ y: 50, vx: 0, vz: 0 }] });
  });

  it("lets the dead fall to the ground, act no more, and be in nobody's way", () => {
    let state = change(arena(["a", "b"]), "a", { alive: false, hp: 0, y: 60, grounded: false });
    state = change(state, "b", { x: 100 });
    const { state: next, actions } = step(state, { a: input({ move: { x: 1, z: 0 }, actions: ACTION_FIRE }) });
    expect(actions.get("a")).toEqual({ accepted: 0, onCooldown: 0, whileDead: ACTION_FIRE });
    expect(get(next, "a").x).toBe(100);
    expect(get(next, "b").x).toBe(100);
    for (state = next; !get(state, "a").grounded; ) state = step(state).state;
    expect(get(state, "a").y).toBeCloseTo(GROUND, 5);
    const gone = change(state, "a", { y: ARENA_3D.killY - 1, grounded: false });
    expect(get(step(gone).state, "a").y).toBe(ARENA_3D.killY - 1);
  });
});

describe("guns", () => {
  it("keep to their fire rate, use up the magazine, reload by themselves, and come back full", () => {
    const { fireIntervalTicks, magazine, reloadTicks } = GUNS_3D.shotgun;
    let state = arena(["a"], "shotgun");
    const shots: number[] = [];
    const last = 1 + fireIntervalTicks * (magazine - 1);
    while (state.tick < last + reloadTicks) {
      const { state: next, actions } = step(state, { a: input({ actions: ACTION_FIRE }) });
      state = next;
      if (actions.get("a")!.accepted) shots.push(state.tick);
      else expect(actions.get("a")!.onCooldown).toBe(ACTION_FIRE);
    }
    expect(shots).toEqual([...Array.from({ length: magazine }, (_, i) => 1 + i * fireIntervalTicks), last + reloadTicks]);
    expect(get(state, "a").ammo).toBe(magazine - 1);
  });

  it("reload on request, unless full or reloading, also when no input comes", () => {
    const full = step(arena(["a"]), { a: input({ actions: ACTION_RELOAD }) });
    expect(full.actions.get("a")!.onCooldown).toBe(ACTION_RELOAD);
    const started = step(change(arena(["a"]), "a", { ammo: 3 }), { a: input({ actions: ACTION_RELOAD }) });
    expect(started.actions.get("a")!.accepted).toBe(ACTION_RELOAD);
    expect(step(started.state, { a: input({ actions: ACTION_RELOAD | ACTION_FIRE }) }).actions.get("a")!.onCooldown).toBe(ACTION_RELOAD | ACTION_FIRE);
    let state = started.state;
    for (let t = 0; t < GUNS_3D.pistol.reloadTicks; t++) state = step(state).state;
    expect(get(state, "a")).toMatchObject({ ammo: GUNS_3D.pistol.magazine, reloadUntil: 0 });
  });

  it("know no dash and no shield: their bits do nothing (S8 AC4)", () => {
    const plain = step(arena(["a"]), { a: input({ move: { x: 1, z: 0 } }) });
    const asked = step(arena(["a"]), { a: input({ move: { x: 1, z: 0 }, actions: ACTION_DASH | ACTION_SHIELD }) });
    expect(asked).toEqual(plain);
  });

  it("hit along the aim in the same tick, take HP and credit the shooter", () => {
    const state = match(["a", "b", "c"], "pistol");
    const { state: after, shot } = shoot3d(world, state, "a", { yaw: 0, pitch: -0.15 });
    expect(shot).toMatchObject({ id: 1, shooterId: "a", weapon: "pistol", from: { x: 100, y: GROUND + EYE_HEIGHT, z: 950 }, ends: [{ hit: "player", targetId: "b", part: "body", damage: 26 }] });
    expect(after.tick).toBe(state.tick);
    expect(get(after, "b").hp).toBe(MAX_HP - 26);
    expect(standings(after).find((s) => s.id === "a")).toMatchObject({ damageDealt: 26 });
    // Without an aim it goes where the player looks.
    expect(shoot3d(world, change(state, "a", { pitch: -0.15 }), "a").shot).toEqual(shot);
  });

  it("don't let one target stop two pellets that each could kill, nor the dead shoot or be shot", () => {
    const state = change(arena(["a", "b", "c"], "shotgun"), "b", { x: 160, hp: 1 });
    const { state: after, shot } = shoot3d(world, change(state, "c", { x: 210 }), "a", { yaw: 0, pitch: -0.2 });
    expect(get(after, "b")).toMatchObject({ alive: false, hp: 0 });
    expect(shot!.ends.filter((e) => e.targetId === "b")).toHaveLength(1);
    expect(shot!.ends.filter((e) => e.targetId === "c").length).toBeGreaterThan(2);
    expect(shoot3d(world, after, "b")).toEqual({ state: after, shot: null });
    expect(shoot3d(world, after, "nobody").shot).toBeNull();
    expect(damagePlayer3d(after, "b", 5)).toBe(after);
    expect(damagePlayer3d(after, "a", 5).players[0]!.hp).toBe(MAX_HP - 5);
  });

  it("are judged against what the shooter saw, but hurt the players as they are now (S10-T09)", () => {
    const then = arena(["a", "b", "c"]);
    const now = change(then, "b", { z: 400, hp: 50 });
    const aim = { yaw: 0, pitch: -0.15 };
    expect(shoot3d(world, change(now, "c", { z: 400 }), "a", aim).shot!.ends[0]!.targetId).toBeNull();
    const { state, shot } = shoot3d(world, now, "a", aim, then);
    expect(shot!.ends[0]).toMatchObject({ targetId: "b" });
    expect(get(state, "b")).toMatchObject({ z: 400, hp: 50 - 26 });
    // Somebody who has died or left since is not in the way.
    for (const gone of [change(now, "b", { alive: false, hp: 0 }), { ...now, players: now.players.filter((p) => p.id !== "b") }]) expect(shoot3d(world, gone, "a", aim, then).shot!.ends[0]!.targetId).toBe("c");
  });
});

describe("a steady hand (S10-T08)", () => {
  const spread = (state: GameState3d, id = "a") => spreadOf(get(state, id), state.tick);

  it("is lost by running and jumping, and comes back 4 ticks after stopping, not after 1", () => {
    let state = step(arena(["a"]), { a: input({ move: { x: 1, z: 0 } }) }).state;
    const { spread: best, runSpread, airSpread } = GUNS_3D.pistol;
    expect(spread(state)).toBeCloseTo(best + runSpread, 9);
    const after = [1, 2, 3, 4].map(() => spread((state = step(state, { a: input() }).state)));
    after.forEach((s, i) => expect(s).toBeCloseTo(best + runSpread * (0.75 - 0.25 * i), 9));
    const jumped = step(state, { a: input({ actions: ACTION_JUMP }) }).state;
    expect(spread(jumped)).toBeCloseTo(best + runSpread + airSpread, 9);
    // Without an input, too.
    expect(get(step(step(arena(["a"]), { a: input({ move: { x: 0.5, z: 0 } }) }).state).state, "a").unrest).toBeCloseTo(0.25, 9);
  });

  it("of a sniper needs the scope for 8 ticks, which slows the player", () => {
    let state = arena(["a"], "sniper");
    const scope = GUNS_3D.sniper.scope!;
    const aiming = { a: input({ actions: ACTION_SCOPE }) };
    for (let t = 0; t < scope.ticks; t++) {
      state = step(state, aiming).state;
      expect(spread(state)).toBe(GUNS_3D.sniper.spread);
    }
    expect(spread((state = step(state, aiming).state))).toBe(scope.spread);
    const { x } = get(state, "a");
    const walked = step(state, { a: input({ move: { x: 1, z: 0 }, actions: ACTION_SCOPE }) }).state;
    expect(get(walked, "a").x).toBeCloseTo(x + PLAYER_SPEED * scope.speed, 9);
    expect(spread(walked)).toBeGreaterThan(scope.spread * 10);
    // Letting go for one tick starts again, and so does reloading.
    expect(get(step(state, { a: input() }).state, "a").scopedSince).toBe(0);
    const reloading = step(change(state, "a", { ammo: 1 }), { a: input({ actions: ACTION_SCOPE | ACTION_RELOAD }) }).state;
    expect(get(step(reloading, aiming).state, "a").scopedSince).toBe(0);
    // The last shot of a magazine still goes through the scope.
    const last = step(change(state, "a", { ammo: 1 }), { a: input({ actions: ACTION_SCOPE | ACTION_FIRE }) });
    expect(last.actions.get("a")!.accepted).toBe(ACTION_FIRE);
    expect(spread(last.state)).toBe(scope.spread);
  });

  it("does nothing for the other guns, and nobody aims faster by the scope's bit", () => {
    const plain = step(arena(["a"]), { a: input({ move: { x: 1, z: 0 } }) });
    expect(step(arena(["a"]), { a: input({ move: { x: 1, z: 0 }, actions: ACTION_SCOPE }) })).toEqual(plain);
  });
});

describe("doors (S10-T05)", () => {
  const citadel = createWorld3d(CITADEL);
  const [door] = CITADEL.doors;
  const play = (state: GameState3d, inputs: Record<string, PlayerInput3d> = {}) => stepWithActions3d(citadel, state, new Map(Object.entries(inputs)));
  const USE = { a: input({ actions: ACTION_USE }) };
  /** `a` west of the first door and `b` east of it, in the passage. */
  function passage(): GameState3d {
    let state = createState3d(7);
    for (const id of ["a", "b"]) state = addPlayer3d(citadel, state, id, "sniper");
    state = change(change(state, "a", { x: 830, y: GROUND, z: 970, yaw: 0 }), "b", { x: 960, y: GROUND, z: 970, yaw: Math.PI });
    state = startMatch3d(citadel, state);
    return { ...state, match: { ...state.match!, pickups: [] } };
  }
  const later = (state: GameState3d): GameState3d => ({ ...state, tick: state.tick + DOOR_COOLDOWN_TICKS });

  it("start open, and close and open again with the switch, once per second", () => {
    const start = passage();
    expect(start.doors).toEqual([{ open: true, changedAt: 0 }, { open: true, changedAt: 0 }]);
    const closed = play(start, USE);
    expect(closed.actions.get("a")).toMatchObject({ accepted: ACTION_USE, onCooldown: 0 });
    expect(closed.state.doors).toEqual([{ open: false, changedAt: 1 }, { open: true, changedAt: 0 }]);
    const again = play(closed.state, USE);
    expect(again.actions.get("a")).toMatchObject({ accepted: 0, onCooldown: ACTION_USE });
    expect(again.state.doors).toBe(closed.state.doors);
    expect(play(later(closed.state), USE).state.doors[0]!.open).toBe(true);
    expect(hashState3d(closed.state)).not.toBe(hashState3d({ ...closed.state, doors: start.doors }));
  });

  it("can only be used from near the switch, by the living, and with a second input too", () => {
    const start = passage();
    expect(play(change(start, "a", { x: 700 }), USE).state.doors[0]!.open).toBe(true);
    const dead = play(change(start, "a", { alive: false, hp: 0 }), USE);
    expect(dead.actions.get("a")).toEqual({ accepted: 0, onCooldown: 0, whileDead: ACTION_USE });
    expect(dead.state.doors[0]!.open).toBe(true);
    expect(advancePlayerWithActions3d(citadel, { ...start, tick: 5 }, "a", USE.a).state.doors[0]!.open).toBe(false);
    // Before a match there are none to use, and the first map has none at all.
    expect(useDoor(citadel, [], get(start, "a"), [], 3)).toEqual([{ open: false, changedAt: 3 }, { open: true, changedAt: 0 }]);
    expect(step(arena(["a"]), USE).actions.get("a")!.onCooldown).toBe(ACTION_USE);
  });

  it("don't close on anybody, but do on the dead", () => {
    const { min, max } = door!;
    for (const x of [min.x - PLAYER_RADIUS + 1, (min.x + max.x) / 2, max.x + PLAYER_RADIUS - 1]) {
      const inside = change(passage(), "b", { x });
      expect(play(inside, USE).state.doors[0]!.open).toBe(true);
      expect(play(change(inside, "b", { alive: false, hp: 0 }), USE).state.doors[0]!.open).toBe(false);
    }
  });

  it("stop players and shots when closed, and neither when open (S10 AC5)", () => {
    const open = passage();
    const closed = play(open, USE).state;
    const run = (from: GameState3d) => {
      let state = change(from, "b", { z: 1015 });
      for (let t = 0; t < 30; t++) state = play(state, { a: input({ move: { x: 1, z: 0 } }) }).state;
      return get(state, "a").x;
    };
    expect(run(open)).toBeGreaterThan(1000);
    expect(run(closed)).toBeCloseTo(door!.min.x - PLAYER_RADIUS, 0);
    const steady = (state: GameState3d) => change(state, "a", { scopedSince: 1, unrest: 0 });
    const aim = { yaw: 0, pitch: -0.25 };
    expect(shoot3d(citadel, steady({ ...open, tick: 20 }), "a", aim).shot!.ends[0]).toMatchObject({ hit: "player", targetId: "b" });
    expect(shoot3d(citadel, steady({ ...closed, tick: 20 }), "a", aim).shot!.ends[0]).toMatchObject({ hit: "solid", targetId: null, through: null });
    // As the shooter saw them (S10-T09).
    expect(shoot3d(citadel, steady({ ...closed, tick: 20 }), "a", aim, open).shot!.ends[0]).toMatchObject({ targetId: "b" });
  });
});

describe("the zone", () => {
  it("covers the whole map at first, shrinks every 30 s, and stays at its last size", () => {
    const { width, depth } = ARENA_3D;
    expect(isOutsideZone3d(zoneAt3d(ARENA_3D, 0), { x: 0, z: 0 })).toBe(false);
    ZONE_RADII_3D.forEach((radius, i) => expect(zoneAt3d(ARENA_3D, i * ZONE_SHRINK_INTERVAL_TICKS)).toEqual({ x: width / 2, z: depth / 2, radius }));
    expect(zoneAt3d(ARENA_3D, MATCH_TICKS * 2).radius).toBe(ZONE_RADII_3D.at(-1));
    expect(nextZoneShrink3d(ARENA_3D, 0)).toEqual({ elapsed: ZONE_SHRINK_INTERVAL_TICKS, radius: ZONE_RADII_3D[1] });
    expect(nextZoneShrink3d(ARENA_3D, MATCH_TICKS)).toBeNull();
  });

  it("hurts whoever is outside, at any height, and nobody without a match", () => {
    const state = { ...match(["a", "b"]), tick: ZONE_SHRINK_INTERVAL_TICKS };
    const placed = change(change(state, "a", { x: 40, z: 40, y: 500 }), "b", { x: 800, z: 600 });
    const after = updateMatch3d(world, placed);
    expect(after.players.map((p) => p.hp)).toEqual([MAX_HP - 1, MAX_HP]);
    const without = arena(["a"]);
    expect(updateMatch3d(world, without)).toBe(without);
    const dead = change(placed, "a", { alive: false, hp: 0 });
    expect(get(updateMatch3d(world, dead), "a").hp).toBe(0);
  });

  it("credits a kill to whoever hit the player in the same tick, and otherwise to nobody", () => {
    const start = { ...match(["a", "b", "c"]), tick: ZONE_SHRINK_INTERVAL_TICKS };
    const placed = change(change(start, "a", { x: 40, z: 40, hp: 2 }), "c", { x: 800 });
    const eliminations = (state: GameState3d) => standings(state).find((s) => s.id === "b")!.eliminations;
    expect(eliminations(updateMatch3d(world, damagePlayer3d(placed, "a", 1, "b")))).toBe(1);
    expect(eliminations(updateMatch3d(world, change(placed, "a", { hp: 1 })))).toBe(0);
  });

  it("is not the only danger: falling out of the map kills (S8-T04)", () => {
    const fallen = updateMatch3d(world, change(match(["a", "b", "c"]), "a", { y: ARENA_3D.killY - 1 }));
    expect(get(fallen, "a")).toMatchObject({ alive: false, hp: 0 });
    expect(standings(fallen).find((s) => s.id === "a")!.deaths).toBe(1);
  });
});

describe("pickups", () => {
  const pickup = (extra: Partial<Pickup3d> = {}): Pickup3d => ({ id: 1, kind: "health", x: 100, y: GROUND, z: 950, ...extra });
  const withPickup = (state: GameState3d, p: Pickup3d): GameState3d => ({ ...state, match: { ...state.match!, pickups: [p] } });

  it("lie where a player can stand: on the floor, ramps, crates and platforms, never on a wall, and in the zone", () => {
    let rng: RngState = { seed: 5 };
    const zone = zoneAt3d(ARENA_3D, 0);
    const heights = new Set<number>();
    for (let i = 0; i < 1_500; i++) {
      const [place, next] = randomPickupPlace3d(world, rng, zone);
      rng = next;
      heights.add(Math.round(place.y));
      expect(isOutsideZone3d(zone, place)).toBe(false);
      expect(place.x).toBeGreaterThanOrEqual(PLAYER_RADIUS);
      expect(place.x).toBeLessThanOrEqual(ARENA_3D.width - PLAYER_RADIUS);
    }
    for (const height of [0, 50, 100, 120]) expect(heights).toContain(height);
    expect(Math.max(...heights)).toBe(120);
    const last = zoneAt3d(ARENA_3D, MATCH_TICKS);
    for (let i = 0; i < 50; i++) {
      const [place, next] = randomPickupPlace3d(world, rng, last);
      rng = next;
      expect(isOutsideZone3d(last, place)).toBe(false);
    }
  });

  it("are drawn again where there is no ground at all", () => {
    // A floor of which only the western half exists.
    const half = createWorld3d({ ...ARENA_3D, solids: [{ kind: "floor", min: { x: 0, y: -40, z: 0 }, max: { x: 800, y: 0, z: 1200 } }] });
    let rng: RngState = { seed: 1 };
    for (let i = 0; i < 50; i++) {
      const [place, next] = randomPickupPlace3d(half, rng, zoneAt3d(ARENA_3D, 0));
      rng = next;
      expect(place.x).toBeLessThan(800 + PLAYER_RADIUS);
    }
  });

  it("heal up to full health, go to the nearest player who touches them, and come back after 10 s", () => {
    let state = withPickup(change(change(match(["a", "b"]), "a", { hp: 30 }), "b", { x: 120, hp: 90 }), pickup({ x: 115 }));
    state = updateMatch3d(world, state);
    expect(state.players.map((p) => p.hp)).toEqual([30, MAX_HP]);
    expect(state.match!.pickups).toEqual([]);
    expect(state.match!.respawns).toEqual([{ kind: "health", at: state.tick + PICKUP_RESPAWN_TICKS }]);
    const back = updateMatch3d(world, { ...state, tick: state.tick + PICKUP_RESPAWN_TICKS });
    expect(back.match!.pickups).toMatchObject([{ kind: "health" }]);
    expect(back.match!.respawns).toEqual([]);
    // `b` touches this one too, but is further away.
    const healed = updateMatch3d(world, withPickup(change(change(match(["a", "b"]), "a", { hp: 30 }), "b", { x: 120 }), pickup()));
    expect(get(healed, "a").hp).toBe(30 + HEALTH_PICKUP_HP);
  });

  it("are out of reach from another level, and for the dead", () => {
    const above = withPickup(match(["a", "b"]), pickup({ y: 120 }));
    expect(updateMatch3d(world, above).match!.pickups).toHaveLength(1);
    const dead = withPickup(change(match(["a", "b"]), "a", { alive: false }), pickup());
    expect(updateMatch3d(world, dead).match!.pickups).toHaveLength(1);
  });

  it("of the other kind fill the magazine and end the reload", () => {
    const empty = change(match(["a", "b"]), "a", { ammo: 0, reloadUntil: 500, fireReadyAt: 500 });
    const { ammo, reloadUntil, fireReadyAt } = get(updateMatch3d(world, withPickup(empty, pickup({ kind: "cooldown_reset" }))), "a");
    expect([ammo, reloadUntil, fireReadyAt]).toEqual([GUNS_3D.pistol.magazine, 0, 0]);
  });
});

describe("the end of a match", () => {
  it("comes with one player left, who gets the bonus, by Classic's rules", () => {
    let state = match(["a", "b"]);
    expect(checkMatchEnd(state)).toBe(state);
    state = checkMatchEnd(damagePlayer3d(state, "b", MAX_HP, "a"));
    expect(state.match!.end).toEqual({ tick: 0, reason: "elimination" });
    expect(standings(state)).toMatchObject([{ id: "a", placement: 1, score: ELIMINATION_SCORE + LAST_STANDING_SCORE }, { id: "b", placement: 2 }]);
    expect(updateMatch3d(world, state)).toBe(state);
  });

  it("comes when time is up, or when it is abandoned", () => {
    const state = match(["a", "b"]);
    expect(checkMatchEnd({ ...state, tick: MATCH_TICKS }).match!.end!.reason).toBe("time");
    expect(abandonMatch(state).match!.end!.reason).toBe("abandoned");
  });
});

describe("the state hash", () => {
  /** Eight players who do anything at all, for half a minute of a match. */
  function play(seed: number): GameState3d {
    const guns = ["pistol", "smg", "shotgun", "sniper"] as const;
    let state = createState3d(seed);
    for (let i = 0; i < 8; i++) state = addPlayer3d(world, state, `p${i}`, guns[i % 4]!);
    state = startMatch3d(world, state);
    let script: RngState = { seed: 99 };
    const draw = () => {
      const [value, next] = nextRandom(script);
      script = next;
      return value;
    };
    const held = new Map<string, PlayerInput3d>();
    for (let t = 0; t < 900; t++) {
      if (t % 10 === 0) for (const { id } of state.players) held.set(id, { move: { x: draw() * 2 - 1, z: draw() * 2 - 1 }, yaw: (draw() * 2 - 1) * Math.PI, pitch: draw() - 0.5, actions: Math.floor(draw() * 128) });
      const { state: moved, actions } = stepWithActions3d(world, state, held);
      state = moved;
      for (const [id, { accepted }] of actions) if (accepted & ACTION_FIRE) state = shoot3d(world, state, id).state;
      state = checkMatchEnd(updateMatch3d(world, state));
    }
    return state;
  }

  it("is the same in every run, and the one recorded: it changes only when the 3D rules or the map do", () => {
    const state = play(42);
    expect(hashState3d(play(42))).toBe(hashState3d(state));
    expect(hashState3d(play(43))).not.toBe(hashState3d(state));
    expect(hashState3d(state)).toBe("900:149696630:760af42c");
  });

  it("changes with the last bit of a position, and with anything about the match", () => {
    const state = shoot3d(world, match(["a", "b"]), "a").state;
    const hash = hashState3d(state);
    const others = [
      change(state, "a", { x: 100 + 2 ** -46 }),
      change(state, "b", { airDebt: 1 }),
      change(state, "b", { unrest: 0.5 }),
      change(state, "b", { scopedSince: 1 }),
      { ...state, shots: { ...state.shots, nextId: 9 } },
      { ...state, match: null },
      { ...state, match: { ...state.match!, pickups: [{ id: 9, kind: "health" as const, x: 1, y: 2, z: 3 }] } },
      { ...state, match: { ...state.match!, respawns: [{ kind: "health" as const, at: 5 }] } },
      { ...state, match: { ...state.match!, end: { tick: 1, reason: "time" as const } } },
      damagePlayer3d(change(state, "b", { hp: MAX_HP }), "b", 0, "a"),
    ];
    expect(new Set([hash, ...others.map(hashState3d)]).size).toBe(others.length + 1);
  });
});
