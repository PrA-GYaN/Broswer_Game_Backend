/** The rules of the 3D mode (Sprint 8, second part): actions, damage, zone, pickups, scores, and the state as a whole. */
import { describe, expect, it } from "vitest";
import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_JUMP,
  ACTION_RELOAD,
  ACTION_SHIELD,
  ARENA_3D,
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
  advanceGuns3d,
  advancePlayerWithActions3d,
  bulletAt3d,
  checkMatchEnd,
  clearBullets3d,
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
  standings,
  startMatch3d,
  stepWithActions3d,
  updateMatch3d,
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

  it("hit along the aim, take HP and credit the shooter", () => {
    let state = match(["a", "b", "c"], "sniper");
    const shot = shoot3d(world, state, "a", 0, { yaw: 0, pitch: -0.1 });
    expect(shot.fired).toHaveLength(1);
    expect(shot.fired[0]).toMatchObject({ x: 100, y: GROUND + EYE_HEIGHT, z: 950 });
    state = shot.state;
    const ended = [];
    while (state.guns.bullets.length > 0) {
      const flown = advanceGuns3d(world, state, state.players);
      state = flown.state;
      ended.push(...flown.ended);
    }
    expect(ended).toMatchObject([{ reason: "hit", targetId: "b", damage: GUNS_3D.sniper.closeDamage }]);
    expect(get(state, "b").hp).toBe(MAX_HP - GUNS_3D.sniper.closeDamage);
    expect(standings(state).find((s) => s.id === "a")).toMatchObject({ damageDealt: GUNS_3D.sniper.closeDamage });
  });

  it("give a bullet a head start of at most 3 ticks, which can already hit", () => {
    const state = arena(["a", "b"], "sniper");
    const { speed, drag } = GUNS_3D.sniper;
    const ahead = shoot3d(world, change(state, "b", { z: 400 }), "a", 99).state.guns.bullets[0]!;
    expect(ahead.travelled).toBeCloseTo(speed * (1 + (1 - drag) + (1 - drag) ** 2), 0);
    expect(shoot3d(world, state, "a", 3, { yaw: 0, pitch: -0.1 }).ended).toMatchObject([{ targetId: "b" }]);
  });

  it("don't let one target stop two bullets that each could kill, nor the dead shoot", () => {
    const state = change(arena(["a", "b", "c"], "shotgun"), "b", { x: 160, hp: 1 });
    const { state: after, ended } = shoot3d(world, change(state, "c", { x: 210 }), "a", 3, { yaw: 0, pitch: -0.2 });
    expect(get(after, "b")).toMatchObject({ alive: false, hp: 0 });
    expect(ended.filter((e) => e.targetId === "b")).toHaveLength(1);
    expect(shoot3d(world, after, "b")).toEqual({ state: after, fired: [], ended: [] });
    expect(shoot3d(world, after, "nobody").fired).toEqual([]);
    expect(damagePlayer3d(after, "b", 5)).toBe(after);
    expect(damagePlayer3d(after, "a", 5).players[0]!.hp).toBe(MAX_HP - 5);
  });

  it("have bullets that clients can draw from the start alone, and that fall far below the aim at long range (S8 AC3)", () => {
    let state = arena(["a"], "sniper");
    state = change(state, "a", { x: 60, y: 160, z: 640, grounded: false });
    const { state: fired, fired: [start] } = shoot3d(world, state, "a", 0, { yaw: 0, pitch: 0.12 });
    state = fired;
    for (let ticks = 1; ticks <= 9; ticks++) {
      state = advanceGuns3d(world, state, state.players).state;
      const [bullet] = state.guns.bullets;
      const drawn = bulletAt3d("sniper", start!, start!, ticks);
      for (const axis of ["x", "y", "z"] as const) expect(drawn[axis]).toBeCloseTo(bullet![axis], 9);
    }
    const half = bulletAt3d("sniper", start!, start!, 0.5);
    expect(half.x).toBeCloseTo(start!.x + start!.vx / 2, 9);
    // After 700 units a level shot has fallen by more than half a player.
    const level = bulletAt3d("sniper", { x: 0, y: 0, z: 0 }, { vx: GUNS_3D.sniper.speed, vy: 0, vz: 0 }, 13);
    expect(level.x).toBeGreaterThan(700);
    expect(level.y).toBeLessThan(-42);
  });

  it("lose their bullets when the match is over", () => {
    const { state } = shoot3d(world, arena(["a"]), "a");
    const cleared = clearBullets3d(state);
    expect(cleared.removed).toEqual(state.guns.bullets);
    expect(cleared.state.guns.bullets).toEqual([]);
  });
});

describe("the zone", () => {
  it("covers the whole map at first, shrinks every 30 s, and stays at its last size", () => {
    const { width, depth } = ARENA_3D;
    expect(isOutsideZone3d(zoneAt3d(ARENA_3D, 0), { x: 0, z: 0 })).toBe(false);
    ZONE_RADII_3D.forEach((radius, i) => expect(zoneAt3d(ARENA_3D, i * ZONE_SHRINK_INTERVAL_TICKS)).toEqual({ x: width / 2, z: depth / 2, radius }));
    expect(zoneAt3d(ARENA_3D, MATCH_TICKS * 2).radius).toBe(ZONE_RADII_3D.at(-1));
    expect(nextZoneShrink3d(0)).toEqual({ elapsed: ZONE_SHRINK_INTERVAL_TICKS, radius: ZONE_RADII_3D[1] });
    expect(nextZoneShrink3d(MATCH_TICKS)).toBeNull();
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
      if (t % 10 === 0) for (const { id } of state.players) held.set(id, { move: { x: draw() * 2 - 1, z: draw() * 2 - 1 }, yaw: (draw() * 2 - 1) * Math.PI, pitch: draw() - 0.5, actions: Math.floor(draw() * 32) });
      const before = state.players;
      const { state: moved, actions } = stepWithActions3d(world, state, held);
      state = advanceGuns3d(world, moved, before).state;
      for (const [id, { accepted }] of actions) if (accepted & ACTION_FIRE) state = shoot3d(world, state, id, 1).state;
      state = checkMatchEnd(updateMatch3d(world, state));
    }
    return state;
  }

  it("is the same in every run, and the one recorded: it changes only when the 3D rules or the map do", () => {
    const state = play(42);
    expect(hashState3d(play(42))).toBe(hashState3d(state));
    expect(hashState3d(play(43))).not.toBe(hashState3d(state));
    expect(hashState3d(state)).toBe("900:149696630:787473be");
  });

  it("changes with the last bit of a position, and with anything about the match", () => {
    const state = shoot3d(world, match(["a", "b"]), "a").state;
    const hash = hashState3d(state);
    const others = [
      change(state, "a", { x: 100 + 2 ** -46 }),
      change(state, "b", { airDebt: 1 }),
      { ...state, match: null },
      { ...state, match: { ...state.match!, pickups: [{ id: 9, kind: "health" as const, x: 1, y: 2, z: 3 }] } },
      { ...state, match: { ...state.match!, respawns: [{ kind: "health" as const, at: 5 }] } },
      { ...state, match: { ...state.match!, end: { tick: 1, reason: "time" as const } } },
      damagePlayer3d(change(state, "b", { hp: MAX_HP }), "b", 0, "a"),
      clearBullets3d(state).state,
    ];
    expect(new Set([hash, ...others.map(hashState3d)]).size).toBe(others.length + 1);
  });
});
