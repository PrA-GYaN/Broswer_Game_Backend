/** Guns (Sprint 7): the weapon table, ammo, reload, fire rate, recoil, spread, flight, hits, head start and determinism. */
import { describe, expect, it } from "vitest";
import {
  ACTION_DASH,
  ACTION_FIRE,
  ACTION_RELOAD,
  ACTION_SHIELD,
  ARENA_HEIGHT,
  ARENA_WIDTH,
  DASH_SPEED,
  GUNS,
  LASER_RANGE,
  MATCH_TICKS,
  MAX_HEAD_START_TICKS,
  MAX_HP,
  PLAYER_RADIUS,
  SHIELD_TICKS,
  WEAPON_IDS,
  addPlayer,
  advanceBullets,
  advancePlayerWithActions,
  bulletDistance,
  checkMatchEnd,
  clearBullets,
  createPlayer,
  createState,
  damagePlayer,
  fireGun,
  fireIntervalOf,
  hashState,
  nextRandom,
  recoilAt,
  removePlayer,
  startMatch,
  step,
  stepWithActions,
  updateMatch,
  type BulletEnd,
  type GameState,
  type GunId,
  type PlayerInput,
  type PlayerState,
  type RngState,
} from "../src/index.js";
import { applyPickup } from "../src/pickups.js";

const GUN_IDS = WEAPON_IDS.filter((id) => id !== "laser");
const act = (actions: number, extra: Partial<PlayerInput> = {}): PlayerInput => ({ move: { x: 0, y: 0 }, aim: 0, actions, ...extra });
const one = (input: PlayerInput) => new Map([["a", input]]);
/** Frozen, so that any write throws. */
function arena(...players: PlayerState[]): GameState {
  const state = createState(1);
  return Object.freeze({ ...state, players: Object.freeze(players.map((p) => Object.freeze(p))) });
}
const get = (state: GameState, id = "a") => state.players.find((p) => p.id === id)!;
const gunner = (weapon: GunId, x = 400, y = 450) => createPlayer("a", x, y, weapon);
/** A pistol shot is off by at most 0.015 rad: 6 units at 400, less than a player's radius. */
const shoot = (state: GameState, aim = 0, headStart = 0) => fireGun(state, "a", aim, headStart);

/** Lets the bullets fly while nobody moves, until all have ended. */
function flyOut(state: GameState, limit = 200): { state: GameState; ended: BulletEnd[] } {
  const ended: BulletEnd[] = [];
  for (let i = 0; i < limit && state.guns.bullets.length > 0; i++) {
    const next = advanceBullets(step(state), state.players);
    state = next.state;
    ended.push(...next.ended);
  }
  expect(state.guns.bullets).toEqual([]);
  return { state, ended };
}

describe("the weapon table (GAME-12)", () => {
  it.each(GUN_IDS)("%s: its bullets reach their range, and its damage is in whole HP", (id) => {
    const gun = GUNS[id];
    expect(gun.speed / gun.drag).toBeGreaterThan(gun.range);
    for (const damage of [gun.damage, gun.closeDamage]) expect(Number.isInteger(damage) && damage > 0).toBe(true);
    expect(gun.magazine).toBeLessThanOrEqual(255); // sent as a uint8
  });

  it("gives every weapon its strengths and weaknesses", () => {
    const { pistol, smg, shotgun, sniper } = GUNS;
    const least = (key: "spread" | "reloadTicks" | "fireIntervalTicks" | "range" | "damage") => GUN_IDS.toSorted((a, b) => GUNS[a][key] - GUNS[b][key]);
    expect(least("reloadTicks")[0]).toBe("pistol");
    expect(pistol.spread).toBeLessThan(smg.spread / 2);
    expect(least("fireIntervalTicks")).toEqual(["smg", "pistol", "shotgun", "sniper"]);
    expect(least("damage")).toEqual(["smg", "shotgun", "pistol", "sniper"]);
    expect(least("range")).toEqual(["shotgun", "smg", "pistol", "sniper"]);
    expect(least("reloadTicks").at(-1)).toBe("shotgun");
    // Every pellet on the target nearly kills; the sniper's single bullet is weak that close.
    expect(shotgun.pellets * shotgun.damage).toBeGreaterThan(0.9 * MAX_HP);
    expect(sniper.speed).toBeGreaterThan(2 * Math.max(pistol.speed, smg.speed, shotgun.speed));
    expect(sniper.closeDamage).toBeLessThan(sniper.damage / 2);
    expect(LASER_RANGE).toBeLessThan(smg.range);
  });
});

describe("ammo, reload and fire rate (GAME-14, R30-10-00)", () => {
  /** Holds these actions for some ticks and returns the ticks at which each was accepted. */
  function hold(weapon: GunId, actions: number, ticks: number) {
    let state = arena(gunner(weapon));
    const fired: number[] = [];
    for (let i = 0; i < ticks; i++) {
      const next = stepWithActions(state, one(act(actions)));
      state = next.state;
      const { accepted, onCooldown } = next.actions.get("a")!;
      expect(accepted | onCooldown).toBe(actions);
      if (accepted & ACTION_FIRE) fired.push(state.tick);
    }
    return { state, fired };
  }

  it.each(GUN_IDS)("%s: fires at its interval until the magazine is empty, then not before the reload is over", (id) => {
    const { magazine, fireIntervalTicks, reloadTicks } = GUNS[id];
    const last = 1 + (magazine - 1) * fireIntervalTicks;
    const { fired } = hold(id, ACTION_FIRE, last + Math.max(reloadTicks, fireIntervalTicks));
    expect(fired).toEqual([...Array.from({ length: magazine }, (_, i) => 1 + i * fireIntervalTicks), last + Math.max(reloadTicks, fireIntervalTicks)]);
    expect(fireIntervalOf(id)).toBe(fireIntervalTicks);
  });

  it("starts a reload with the last round, which goes on without inputs and fills the magazine", () => {
    let state = step(arena({ ...gunner("pistol"), ammo: 1 }), one(act(ACTION_FIRE)));
    expect(get(state)).toMatchObject({ ammo: 0, reloadUntil: 1 + GUNS.pistol.reloadTicks });
    while (state.tick < GUNS.pistol.reloadTicks) state = step(state);
    expect(get(state).ammo).toBe(0);
    expect(get(step(state))).toMatchObject({ ammo: GUNS.pistol.magazine, reloadUntil: 0 });
  });

  it("RELOAD starts one early, blocks fire until it is over, and is refused during a reload and with a full magazine", () => {
    const full = stepWithActions(arena(gunner("smg")), one(act(ACTION_RELOAD)));
    expect(full.actions.get("a")).toEqual({ accepted: 0, onCooldown: ACTION_RELOAD, whileDead: 0 });
    const start = stepWithActions(arena({ ...gunner("smg"), ammo: 5 }), one(act(ACTION_RELOAD)));
    expect(start.actions.get("a")!.accepted).toBe(ACTION_RELOAD);
    expect(get(start.state)).toMatchObject({ ammo: 5, reloadUntil: 1 + GUNS.smg.reloadTicks });
    const during = stepWithActions(start.state, one(act(ACTION_FIRE | ACTION_RELOAD)));
    expect(during.actions.get("a")).toEqual({ accepted: 0, onCooldown: ACTION_FIRE | ACTION_RELOAD, whileDead: 0 });
    expect(get(during.state)).toEqual(get(start.state));
  });

  it("lets a second input in the same tick neither fire again nor cheat the reload", () => {
    const first = stepWithActions(arena({ ...gunner("smg"), ammo: 2 }), one(act(ACTION_FIRE)));
    const second = advancePlayerWithActions(first.state, "a", act(ACTION_FIRE));
    expect(second.actions.get("a")).toEqual({ accepted: 0, onCooldown: ACTION_FIRE, whileDead: 0 });
    expect(get(second.state).ammo).toBe(1);
    const reloaded = advancePlayerWithActions(first.state, "a", act(ACTION_RELOAD));
    const third = advancePlayerWithActions({ ...reloaded.state, tick: 40 }, "a", act(ACTION_FIRE));
    expect(third.actions.get("a")!.accepted).toBe(0);
  });

  it("has a dash but no shield with a gun, and nothing to reload in a laser (GAME-15, R85-03-00)", () => {
    const all = ACTION_FIRE | ACTION_DASH | ACTION_SHIELD | ACTION_RELOAD;
    const gun = stepWithActions(arena(gunner("sniper")), one(act(all)));
    expect(gun.actions.get("a")).toEqual({ accepted: ACTION_FIRE | ACTION_DASH | ACTION_RELOAD, onCooldown: ACTION_SHIELD, whileDead: 0 });
    expect(get(gun.state)).toMatchObject({ shieldUntil: 0, dashTicksLeft: 4 });
    const laser = stepWithActions(arena(createPlayer("a", 400, 450)), one(act(all)));
    expect(laser.actions.get("a")).toEqual({ accepted: ACTION_FIRE | ACTION_DASH | ACTION_SHIELD, onCooldown: 0, whileDead: 0 });
    expect(get(laser.state)).toMatchObject({ weapon: "laser", ammo: 0, reloadUntil: 0, recoil: 0 });
  });

  it("death ends a reload, and a dead player can't start one (R85-08-00)", () => {
    const reloading = step(arena({ ...gunner("shotgun"), ammo: 1 }), one(act(ACTION_FIRE)));
    const dead = damagePlayer(reloading, "a", MAX_HP);
    expect(get(dead)).toMatchObject({ alive: false, ammo: 0, reloadUntil: 0 });
    const next = stepWithActions(dead, one(act(ACTION_FIRE | ACTION_RELOAD)));
    expect(next.actions.get("a")).toEqual({ accepted: 0, onCooldown: 0, whileDead: ACTION_FIRE | ACTION_RELOAD });
    expect(get(next.state)).toEqual(get(dead));
  });

  it("a cooldown reset fills the magazine at once", () => {
    const empty = { ...gunner("pistol"), ammo: 0, reloadUntil: 30, fireReadyAt: 20 };
    expect(applyPickup(empty, "cooldown_reset", 10)).toMatchObject({ ammo: GUNS.pistol.magazine, reloadUntil: 0, fireReadyAt: 10 });
    expect(applyPickup(createPlayer("a", 0, 0), "cooldown_reset", 10).ammo).toBe(0);
  });
});

describe("recoil and spread (GAME-14)", () => {
  it("recoil grows with every shot up to its limit, and wears off", () => {
    const { recoil, maxRecoil, recoilRecovery, fireIntervalTicks } = GUNS.smg;
    let state = arena(gunner("smg"));
    const seen: number[] = [];
    for (let i = 0; i < 20 * fireIntervalTicks; i++) {
      const next = stepWithActions(state, one(act(ACTION_FIRE)));
      state = next.state;
      if (next.actions.get("a")!.accepted) seen.push(get(state).recoil);
    }
    expect(seen[0]).toBe(0);
    expect(seen[1]).toBeCloseTo(recoil - fireIntervalTicks * recoilRecovery, 9);
    expect(seen).toEqual(seen.toSorted((a, b) => a - b));
    expect(seen.at(-1)).toBe(maxRecoil);
    expect(recoilAt(GUNS.smg, get(state), state.tick + 200)).toBe(0);
  });

  it("keeps every bullet within the spread, and uses all of it", () => {
    let state = arena({ ...gunner("smg"), recoil: 0.05 });
    const limit = GUNS.smg.spread + 0.05;
    const angles: number[] = [];
    for (let i = 0; i < 500; i++) {
      const shot = shoot(state, 1);
      state = shot.state;
      angles.push(shot.fired[0]!.angle - 1);
    }
    expect(Math.max(...angles.map(Math.abs))).toBeLessThanOrEqual(limit);
    expect(Math.max(...angles)).toBeGreaterThan(0.95 * limit);
    expect(Math.min(...angles)).toBeLessThan(-0.95 * limit);
  });

  it("draws the spread from a stream of its own, so shots leave the game's RNG alone", () => {
    const start = arena(gunner("shotgun"));
    const { state, fired } = shoot(start);
    expect(state.rng).toBe(start.rng);
    expect(state.guns.rng).not.toEqual(start.guns.rng);
    expect(fired).toHaveLength(GUNS.shotgun.pellets);
    expect(new Set(fired.map((b) => b.angle)).size).toBe(GUNS.shotgun.pellets);
    expect(fired.map((b) => b.id)).toEqual(fired.map((_, i) => 1 + i));
    expect(shoot(start)).toEqual({ state, fired, ended: [] });
  });
});

describe("flight (GAME-13, R80-04-00)", () => {
  const hitTick = (weapon: GunId, distance: number) => {
    const { ended } = flyOut(shoot(arena(gunner(weapon), createPlayer("t", 400 + distance, 450))).state);
    return ended.find((e) => e.targetId === "t")!.tick;
  };

  it("takes longer to a farther target, and more than in proportion because of drag", () => {
    expect(hitTick("pistol", 200)).toBeLessThan(hitTick("pistol", 300));
    expect(hitTick("pistol", 300)).toBeLessThan(hitTick("pistol", 460));
    const time = (gun: GunId, distance: number) => {
      let ticks = 0;
      while (bulletDistance(GUNS[gun], ticks) < distance) ticks += 0.01;
      return ticks;
    };
    for (const id of GUN_IDS) expect(time(id, GUNS[id].range * 0.99)).toBeGreaterThan(2 * time(id, GUNS[id].range * 0.495));
  });

  it("loses the same part of its speed every tick, and bulletDistance says where it is", () => {
    let { state } = shoot(arena(gunner("sniper", 100, 450)));
    for (let i = 1; i <= 8; i++) {
      state = advanceBullets(step(state), state.players).state;
      const [bullet] = state.guns.bullets;
      expect(bullet!.speed).toBeCloseTo(GUNS.sniper.speed * (1 - GUNS.sniper.drag) ** i, 9);
      expect(bullet!.travelled).toBeCloseTo(bulletDistance(GUNS.sniper, i), 9);
    }
    const { speed, drag, range } = GUNS.sniper;
    expect(bulletDistance(GUNS.sniper, 0)).toBe(0);
    expect(bulletDistance(GUNS.sniper, 1.5)).toBeCloseTo(speed + 0.5 * speed * (1 - drag), 9);
    expect(bulletDistance(GUNS.sniper, 1e6)).toBe(range);
  });

  it.each(GUN_IDS)("%s: is gone at exactly its range", (id) => {
    const { state, fired } = shoot(arena(gunner(id, 700)));
    const { ended } = flyOut(state);
    expect(ended).toHaveLength(fired.length);
    for (const end of ended) {
      expect(end).toMatchObject({ reason: "range", targetId: null });
      expect(Math.hypot(end.x - 700, end.y - 450)).toBeCloseTo(GUNS[id].range, 6);
    }
    // Just out of reach, and just within it.
    const reach = 700 + GUNS.pistol.range + PLAYER_RADIUS;
    const at = (x: number) => flyOut(shoot(arena(gunner("pistol", 700), createPlayer("t", x, 450))).state).ended[0]!.reason;
    expect([at(reach + 1), at(reach - 1)]).toEqual(["range", "hit"]);
  });

  it("ends at the edge of the arena, on every side", () => {
    for (const [aim, x, y] of [[0, ARENA_WIDTH, 450], [Math.PI, 0, 450], [Math.PI / 2, 800, ARENA_HEIGHT], [-Math.PI / 2, 800, 0]] as const) {
      const from = gunner("pistol", x === 0 ? 100 : x === ARENA_WIDTH ? x - 100 : 800, y === 0 ? 100 : y === ARENA_HEIGHT ? y - 100 : 450);
      const [end] = flyOut(shoot(arena(from), aim).state).ended;
      expect(end!.reason).toBe("wall");
      expect(x === 800 ? end!.y : end!.x).toBeCloseTo(x === 800 ? y : x, 6);
    }
  });
});

describe("a bullet along an axis", () => {
  it("flies past the walls beside it", () => {
    const { state } = shoot(arena(gunner("pistol")));
    const straight = { ...state, guns: { ...state.guns, bullets: [{ ...state.guns.bullets[0]!, angle: 0, dirX: 1, dirY: 0 }] } };
    expect(flyOut(straight).ended).toMatchObject([{ reason: "range", x: 400 + GUNS.pistol.range, y: 450 }]);
  });
});

describe("no bullet passes through a player (R80-05-00)", () => {
  const fastest = GUN_IDS.toSorted((a, b) => GUNS[b].speed - GUNS[a].speed)[0]!;

  it("hits whoever the path meets, wherever in a tick that is", () => {
    // 1 unit at a time over more than a tick of flight, with a target that is thinner than one.
    expect(GUNS[fastest].speed).toBeGreaterThan(PLAYER_RADIUS);
    for (let distance = 2 * PLAYER_RADIUS; distance < 600; distance++) {
      const { state } = flyOut(shoot(arena(gunner(fastest), createPlayer("t", 400 + distance, 450))).state);
      expect(get(state, "t").hp).toBeLessThan(MAX_HP);
    }
  });

  it("agrees with a fine-grained search for random bullets and dashing players", () => {
    let rng: RngState = { seed: 5 };
    const draw = (min: number, max: number) => {
      const [value, next] = nextRandom(rng);
      rng = next;
      return min + value * (max - min);
    };
    let hits = 0;
    let crossings = 0;
    for (let n = 0; n < 4_000; n++) {
      const from = { x: draw(500, 800), y: draw(350, 550) };
      // Two inputs in one tick, both in a dash: the furthest a player can get.
      const heading = draw(-Math.PI, Math.PI);
      const to = { x: from.x + Math.cos(heading) * 2 * DASH_SPEED, y: from.y + Math.sin(heading) * 2 * DASH_SPEED };
      const fired = shoot(arena(gunner(fastest), createPlayer("t", from.x, from.y)), draw(-0.3, 0.3), 3);
      if (fired.ended.length > 0) continue;
      const [bullet] = fired.state.guns.bullets;
      const moved = { ...fired.state, players: [get(fired.state), createPlayer("t", to.x, to.y)] };
      const [end] = advanceBullets(moved, fired.state.players).ended;
      let nearest = Infinity;
      for (let t = 0; t <= 1; t += 0.002) {
        const along = bullet!.travelled + t * bullet!.speed;
        const [bx, by] = [bullet!.originX + bullet!.dirX * along, bullet!.originY + bullet!.dirY * along];
        nearest = Math.min(nearest, Math.hypot(bx - from.x - t * (to.x - from.x), by - from.y - t * (to.y - from.y)));
      }
      if (nearest <= PLAYER_RADIUS) {
        hits++;
        expect(end).toMatchObject({ reason: "hit", targetId: "t" });
        const apart = (p: { x: number; y: number }) => Math.hypot(end!.x - p.x, end!.y - p.y) > PLAYER_RADIUS;
        if (apart(from) && apart(to)) crossings++; // missed by any test of the two ends alone
      } else if (nearest > PLAYER_RADIUS + 0.2) expect(end).toBeUndefined();
    }
    expect(hits).toBeGreaterThan(200);
    expect(crossings).toBeGreaterThan(20);
  });

  it("hits a player who dashes across its path within one tick (R85-04-00)", () => {
    // t starts 25 units above the path and ends 35 below it: at neither end does it touch.
    const { state } = shoot(arena(gunner("sniper"), createPlayer("t", 520, 425)), 0, 1);
    const moved = { ...state, tick: 2, players: [get(state), createPlayer("t", 520, 485)] };
    expect(advanceBullets(moved, state.players).ended).toMatchObject([{ reason: "hit", targetId: "t" }]);
    // Without knowing where t was, they count as having stood still.
    expect(advanceBullets(moved, []).ended).toEqual([]);
  });
});

describe("whom a bullet hits", () => {
  it("does a gun's damage, less from close by for the sniper, and credits the shooter", () => {
    const damage = (weapon: GunId, distance: number) => MAX_HP - get(flyOut(shoot(arena(gunner(weapon), createPlayer("t", 400 + distance, 450))).state).state, "t").hp;
    expect(damage("pistol", 100)).toBe(GUNS.pistol.damage);
    expect(damage("sniper", 100)).toBe(GUNS.sniper.closeDamage);
    expect(damage("sniper", 500)).toBe(GUNS.sniper.damage);
    expect(damage("shotgun", 45)).toBeGreaterThanOrEqual(2 * damage("shotgun", 220));
    const { state } = flyOut(shoot(startMatch(arena(gunner("pistol"), createPlayer("t", 500, 450)))).state);
    expect(state.match!.participants[0]).toMatchObject({ id: "a", damageDealt: GUNS.pistol.damage });
  });

  it("only the first player on its path, and never the shooter or the dead (R85-05-00)", () => {
    const start = arena(gunner("sniper"), createPlayer("far", 600, 450), createPlayer("near", 500, 450));
    expect(flyOut(shoot(start).state).ended).toMatchObject([{ targetId: "near" }]);
    expect(flyOut(shoot(damagePlayer(start, "near", MAX_HP)).state).ended).toMatchObject([{ targetId: "far" }]);
  });

  it("a shield stops it, judged at the moment it arrives (R85-11-00)", () => {
    const shielded = (from: number) => {
      const start = arena(gunner("pistol"), { ...createPlayer("t", 600, 450), shieldUntil: from + SHIELD_TICKS });
      const { state, ended } = flyOut(shoot(start).state);
      return [ended[0]!.reason, get(state, "t").hp];
    };
    expect(shielded(0)).toEqual(["blocked", MAX_HP]);
    expect(shielded(-SHIELD_TICKS + 3)).toEqual(["hit", MAX_HP - GUNS.pistol.damage]); // down again before it arrives
  });

  it("pellets that come after the death of their target fly on (R85-12-00)", () => {
    const start = startMatch(arena(gunner("shotgun"), { ...createPlayer("t", 445, 450), hp: 15 }, createPlayer("u", 1200, 450)));
    const { state, ended } = flyOut(shoot(start).state);
    expect(ended).toHaveLength(GUNS.shotgun.pellets);
    expect(ended.filter((e) => e.targetId === "t")).toHaveLength(2);
    expect(get(state, "t")).toMatchObject({ hp: 0, alive: false });
    expect(state.match!.participants.map((p) => [p.id, p.eliminations, p.deaths, p.damageDealt])).toEqual([["a", 1, 0, 15], ["t", 0, 1, 0], ["u", 0, 0, 0]]);
  });

  it("still hits and gives credit when the shooter has died or left (R85-07-00)", () => {
    const start = startMatch(arena(gunner("pistol"), { ...createPlayer("t", 600, 450), hp: 10 }, createPlayer("u", 1200, 450)));
    const { state } = shoot(start);
    for (const without of [damagePlayer(state, "a", MAX_HP), removePlayer(state, "a")]) {
      const after = flyOut(without).state;
      expect(get(after, "t").alive).toBe(false);
      expect(after.match!.participants[0]).toMatchObject({ id: "a", eliminations: 1, damageDealt: 10 });
    }
  });

  it("nobody fires who is dead, unknown or has a laser", () => {
    for (const state of [arena(createPlayer("a", 400, 450)), damagePlayer(arena(gunner("smg")), "a", MAX_HP), arena()]) {
      expect(shoot(state)).toEqual({ state, fired: [], ended: [] });
    }
  });
});

describe("the head start (LAG-06, R80-08-00)", () => {
  it("is whole ticks of normal flight, and never more than the cap whatever is asked for", () => {
    const start = arena(gunner("pistol"));
    for (const [asked, given] of [[0, 0], [1, 1], [2.9, 2], [3, 3], [4, 3], [1e9, 3], [Infinity, 3], [-5, 0]] as const) {
      const [bullet] = shoot(start, 0, asked).state.guns.bullets;
      expect(bullet!.headStart).toBe(given);
      expect(bullet!.travelled).toBeCloseTo(bulletDistance(GUNS.pistol, given), 9);
    }
    expect((MAX_HEAD_START_TICKS * 1000) / 30).toBeLessThanOrEqual(100);
  });

  it("doesn't skip a player on the way (R85-06-00)", () => {
    for (let distance = 0; distance <= bulletDistance(GUNS.sniper, 3); distance += 5) {
      const { state, fired, ended } = shoot(arena(gunner("sniper"), createPlayer("t", 400 + distance, 450)), 0, 3);
      expect(ended).toMatchObject([{ id: fired[0]!.id, tick: state.tick, targetId: "t" }]);
      expect(state.guns.bullets).toEqual([]);
    }
  });
});

describe("the end of the match (R85-10-00)", () => {
  it("removes every bullet, where it is", () => {
    const { state } = shoot(arena(gunner("sniper")), 0, 2);
    const cleared = clearBullets(state);
    expect(cleared.state.guns.bullets).toEqual([]);
    expect(cleared.ended).toMatchObject([{ id: 1, reason: "match_end", targetId: null }]);
    expect(cleared.ended[0]!.x).toBeCloseTo(400 + bulletDistance(GUNS.sniper, 2), 0);
    expect(clearBullets(cleared.state)).toEqual({ state: cleared.state, ended: [] });
  });
});

describe("determinism with guns (R40-04-00)", () => {
  /** A whole match with all five weapons, like the one of determinism.test.ts. */
  const GOLDEN_GUNS_HASH = "211:1553072167:a5f8f19e:57d8482c:b4cdce0e";

  function play(seed: number, onTick?: (state: GameState) => void): GameState {
    let state = createState(seed);
    let script: RngState = { seed: 7 };
    const draw = () => {
      const [value, next] = nextRandom(script);
      script = next;
      return value;
    };
    for (const [i, weapon] of [...WEAPON_IDS, "smg" as const].entries()) state = addPlayer(state, `p${i}`, weapon);
    state = startMatch(state);
    while (!state.match!.end && state.tick < MATCH_TICKS) {
      const inputs = new Map<string, PlayerInput>();
      for (const { id, x, y } of state.players) {
        const other = state.players[Math.floor(draw() * state.players.length)]!;
        const axis = (offset: number) => (draw() < 0.5 ? Math.floor(draw() * 3) - 1 : Math.sign(offset));
        inputs.set(id, { move: { x: axis(800 - x), y: axis(450 - y) }, aim: Math.atan2(other.y - y, other.x - x), actions: draw() < 0.1 ? Math.floor(draw() * 16) : ACTION_FIRE });
      }
      const before = state.players;
      const { state: moved, actions } = stepWithActions(state, inputs);
      state = advanceBullets(moved, before).state;
      for (const [id, { accepted }] of actions) if (accepted & ACTION_FIRE) state = fireGun(state, id, inputs.get(id)!.aim, Math.floor(draw() * 4)).state;
      state = checkMatchEnd(updateMatch(state));
      onTick?.(state);
    }
    return state;
  }

  it("gives the same bullets, hits and hashes for the same seed and inputs, and others for another seed", () => {
    const runs = [1, 2].map(() => {
      const hashes: string[] = [];
      const end = play(42, (s) => hashes.push(hashState(s)));
      return { hashes, end };
    });
    expect(runs[1]).toEqual(runs[0]);
    const { end } = runs[0]!;
    expect(end.guns.nextBulletId).toBeGreaterThan(50);
    expect(end.match!.participants.some((p) => p.eliminations > 0)).toBe(true);
    expect(hashState(play(43))).not.toBe(hashState(end));
  });

  it("matches the hash recorded from earlier runs", () => {
    expect(hashState(play(42))).toBe(GOLDEN_GUNS_HASH);
  });

  it("hashes every gun field, and nothing of it in a game with lasers only", () => {
    const { state } = shoot(arena(gunner("pistol")));
    const player = get(state);
    const [bullet] = state.guns.bullets;
    const others: GameState[] = [
      ...[{ weapon: "smg" as const }, { ammo: 1 }, { reloadUntil: 9 }, { recoil: 0.01 }].map((change) => ({ ...state, players: [{ ...player, ...change }] })),
      ...[{ id: 7 }, { shooterId: "b" }, { weapon: "smg" as const }, { originX: 1 }, { originY: 1 }, { angle: 1 }, { dirX: 0 }, { dirY: 1 }, { firedAt: 5 }, { headStart: 1 }, { travelled: 1 }, { speed: 1 }].map(
        (change) => ({ ...state, guns: { ...state.guns, bullets: [{ ...bullet!, ...change }] } }),
      ),
      { ...state, guns: { ...state.guns, nextBulletId: 9 } },
      { ...state, guns: { ...state.guns, rng: { seed: 9 } } },
      { ...state, guns: { ...state.guns, bullets: [] } },
    ];
    expect(new Set([state, ...others].map(hashState)).size).toBe(others.length + 1);
    expect(hashState(arena(createPlayer("a", 1, 1))).split(":")).toHaveLength(3);
    expect(hashState(arena(gunner("smg"))).split(":")).toHaveLength(4);
  });
});
