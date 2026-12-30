/** One pellet of a 3D shot: how far, what it touches, and what that costs (S10-T06 to S10-T08, S10-T10). */
import { describe, expect, it } from "vitest";
import {
  ARENA_3D,
  BODY_TOP,
  CITADEL,
  EYE_HEIGHT,
  GUNS_3D,
  HEAD_HEIGHT,
  HEAD_RADIUS,
  LEGS_TOP,
  MAX_PIERCED,
  PLAYER_RADIUS,
  createWorld3d,
  damageAt,
  eyeOf,
  firePellet,
  isScoped,
  pelletsOf,
  recoilAt,
  recoilOffset3d,
  spreadOf,
  type GunId,
  type MapSolid,
  type Material,
  type Target3d,
  type Vec3,
} from "../src/index.js";

const GUN_IDS = ["pistol", "smg", "shotgun", "sniper"] as const;
const M = 50;
const block = (x: [number, number], material: Material = "stone", y: [number, number] = [0, 300]): MapSolid => ({ kind: "wall", min: { x: x[0], y: y[0], z: -100 }, max: { x: x[1], y: y[1], z: 100 }, material });
const worldOf = (...solids: MapSolid[]) => createWorld3d({ ...ARENA_3D, solids }).forPoints;
const nothing = worldOf(block([-900, -899]));
const at = (id: string, x: number, y = 0, z = 0): Target3d => ({ id, x, y, z });
const LEVEL: Vec3 = { x: 1, y: 0, z: 0 };
const eye = (height = 50): Vec3 => ({ x: 0, y: height, z: 0 });

describe("damage", () => {
  /** The table as it was decided, written down a second time (S10 AC2). */
  const TABLE: Record<GunId, Array<[from: number, to: number, body: number, head: number, legs: number]>> = {
    pistol: [[0, 30, 26, 78, 22], [30, 60, 22, 66, 19]],
    smg: [[0, 15, 18, 54, 15], [15, 30, 15, 45, 13], [30, 60, 12, 36, 10]],
    shotgun: [[0, 10, 14, 28, 12], [10, 15, 9, 18, 8], [15, 60, 4, 8, 3]],
    sniper: [[0, 60, 90, 180, 77]],
  };

  it.each(GUN_IDS)("of the %s is that of the table on both sides of every step", (gun) => {
    for (const [from, to, body, head, legs] of TABLE[gun]) {
      for (const distance of [from * M + (from > 0 ? 0.01 : 0), to * M]) {
        expect([damageAt(gun, distance), damageAt(gun, distance, "head"), damageAt(gun, distance, "legs")]).toEqual([body, head, legs]);
      }
    }
  });

  it("never rises with the distance, is whole and at least 1, and the sniper's never falls", () => {
    for (const gun of GUN_IDS) {
      for (const part of ["head", "body", "legs"] as const) {
        const values = Array.from({ length: 80 }, (_, i) => damageAt(gun, i * M, part));
        values.slice(1).forEach((value, i) => expect(value).toBeLessThanOrEqual(values[i]!));
        for (const value of values) expect(Number.isInteger(value) && value >= 1).toBe(true);
        if (gun === "sniper") expect(new Set(values).size).toBe(1);
      }
    }
    expect(damageAt("sniper", 9e9, "body", true)).toBe(45);
  });

  it("is that of the distance from the eye to the hit", () => {
    // The near side of the body is a radius closer than its middle.
    const hit = (middle: number) => firePellet(nothing, "pistol", eye(), LEVEL, [at("b", middle)]).damage;
    expect(hit(30 * M + PLAYER_RADIUS - 0.01)).toBe(26);
    expect(hit(30 * M + PLAYER_RADIUS + 0.01)).toBe(22);
  });
});

describe("a shot", () => {
  it.each(GUN_IDS)("of the %s hits at the longest clear line of Citadel, in one go (S10 AC1)", (gun) => {
    // Along the north walk, past the cover.
    const world = createWorld3d(CITADEL).forPoints;
    let longest = 0;
    for (let z = 20; z < CITADEL.depth; z += 20) {
      for (const from of [20, 60, 1240, 1500]) {
        const end = firePellet(world, gun, { x: from, y: EYE_HEIGHT, z }, LEVEL, []);
        if (end.x - from <= Math.max(longest, 1000)) continue;
        longest = end.x - from;
        const target = at("b", end.x - 30, 0, z);
        expect(firePellet(world, gun, { x: from, y: 50, z }, LEVEL, [target]).targetId ?? firePellet(world, gun, { x: from, y: EYE_HEIGHT, z }, LEVEL, [target]).targetId).toBe("b");
      }
    }
    expect(longest).toBeGreaterThan(1000);
    expect(firePellet(nothing, gun, eye(), LEVEL, [at("b", 2760)])).toMatchObject({ targetId: "b", part: "body" });
  });

  it("knows the head, the body and the legs", () => {
    const part = (height: number, z = 0) => {
      const end = firePellet(nothing, "pistol", { x: 0, y: height, z }, LEVEL, [at("b", 200)]);
      return end.part;
    };
    expect(part(HEAD_HEIGHT)).toBe("head");
    expect(part(HEAD_HEIGHT + HEAD_RADIUS - 0.1)).toBe("head");
    expect(part(HEAD_HEIGHT + HEAD_RADIUS + 0.1)).toBeNull();
    expect(part(HEAD_HEIGHT, HEAD_RADIUS + 0.1)).toBeNull();
    expect(part(BODY_TOP - 0.1)).toBe("body");
    expect(part(LEGS_TOP)).toBe("body");
    expect(part(LEGS_TOP - 0.1)).toBe("legs");
    expect(part(0.1)).toBe("legs");
    expect(part(-0.1)).toBeNull();
    expect(part(50, PLAYER_RADIUS - 0.1)).toBe("body");
    expect(part(50, PLAYER_RADIUS + 0.1)).toBeNull();
  });

  it("hits from above and below, from inside, and nobody behind the gun", () => {
    const fire = (from: Vec3, direction: Vec3) => firePellet(nothing, "pistol", from, direction, [at("b", 0)]);
    const [up, down] = [{ x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }];
    expect(fire({ x: 0, y: 200, z: 0 }, down)).toMatchObject({ part: "head", y: HEAD_HEIGHT + HEAD_RADIUS });
    expect(fire({ x: 15, y: 200, z: 0 }, down)).toMatchObject({ part: "body", y: BODY_TOP });
    expect(fire({ x: 15, y: -50, z: 0 }, up)).toMatchObject({ part: "legs", y: 0 });
    expect(fire({ x: 25, y: 200, z: 0 }, down).targetId).toBeNull();
    expect(fire({ x: 0, y: 50, z: 0 }, LEVEL)).toMatchObject({ part: "body", x: 0 });
    expect(fire({ x: 50, y: 50, z: 0 }, LEVEL).targetId).toBeNull();
    expect(fire({ x: 50, y: HEAD_HEIGHT, z: 0 }, LEVEL)).toMatchObject({ hit: "none", part: null, damage: 0 });
    // Past the cylinder's side, but over its top.
    expect(fire({ x: -100, y: 175, z: 0 }, { x: Math.SQRT1_2, y: -Math.SQRT1_2, z: 0 }).targetId).toBe("b");
    expect(fire({ x: -100, y: 220, z: 0 }, { x: Math.SQRT1_2, y: -Math.SQRT1_2, z: 0 }).targetId).toBeNull();
  });

  it("stops at what comes first: a wall, or the nearest player", () => {
    const wall = worldOf(block([400, 410]));
    expect(firePellet(wall, "sniper", eye(), LEVEL, [at("b", 500)])).toMatchObject({ hit: "solid", x: 400, targetId: null, damage: 0 });
    expect(firePellet(wall, "sniper", eye(), LEVEL, [at("b", 300), at("c", 200), at("d", 250)]).targetId).toBe("c");
  });
});

describe("shooting through things (S10-T10, S10 AC5)", () => {
  const through = (solids: MapSolid[], targets = [at("b", 600)]) => firePellet(worldOf(...solids), "sniper", eye(), LEVEL, targets);

  it("works once, for thin wood, with half the damage", () => {
    expect(through([block([400, 412], "wood")])).toMatchObject({ targetId: "b", damage: 45, through: { x: 400, y: 50, z: 0 } });
    // Someone in front of it takes everything.
    expect(through([block([400, 412], "wood")], [at("b", 300)])).toMatchObject({ damage: 90, through: null });
    expect(through([block([400, 412], "wood")], [])).toMatchObject({ hit: "none", through: { x: 400 } });
    expect(through([block([400, 412], "wood"), block([450, 462], "wood")])).toMatchObject({ hit: "solid", x: 450, targetId: null, through: { x: 400 } });
    expect(through([block([400, 412], "wood"), block([412, 420])])).toMatchObject({ hit: "solid", targetId: null });
  });

  it("does not work for thick wood, stone and metal", () => {
    expect(through([block([400, 400 + MAX_PIERCED + 1], "wood")])).toMatchObject({ hit: "solid", x: 400, targetId: null, through: null });
    for (const material of ["stone", "metal"] as const) expect(through([block([400, 401], material)])).toMatchObject({ hit: "solid", x: 400, targetId: null, through: null });
  });
});

describe("accuracy (S10-T08, S10 AC4)", () => {
  const calm = { recoil: 0, unrest: 0, grounded: true, scopedSince: 0, yaw: 1, pitch: 0.2 };
  const off = (d: Vec3) => [Math.abs(Math.atan2(d.z, d.x) - 1), Math.abs(Math.asin(d.y) - 0.2)];

  it.each(GUN_IDS)("of a first %s shot standing still is its stated spread, and it is worse on the run and in the air", (weapon) => {
    const { spread, pellets } = GUNS_3D[weapon];
    let widest = 0;
    let rng = { seed: 5 };
    for (let i = 0; i < 200; i++) {
      const shot = pelletsOf({ ...calm, weapon }, 100, rng);
      rng = shot.rng;
      expect(shot.pellets).toHaveLength(pellets);
      for (const d of shot.pellets) {
        expect(Math.hypot(d.x, d.y, d.z)).toBeCloseTo(1, 9);
        widest = Math.max(widest, ...off(d));
      }
    }
    expect(widest).toBeLessThanOrEqual(spread + 1e-9);
    expect(widest).toBeGreaterThan(spread * 0.9);
    const [still, running, jumping] = [calm, { ...calm, unrest: 1 }, { ...calm, unrest: 1, grounded: false }].map((s) => spreadOf({ ...s, weapon }, 100));
    expect(running!).toBeGreaterThan(still! * 1.2);
    expect(jumping!).toBeGreaterThan(running! * 1.2);
  });

  it("is the scope's once it has been up for long enough", () => {
    const scoped = { ...calm, weapon: "sniper" as const, scopedSince: 92 };
    expect([isScoped(scoped, 99), isScoped(scoped, 100)]).toEqual([false, true]);
    expect(spreadOf(scoped, 100)).toBe(GUNS_3D.sniper.scope!.spread);
    expect(isScoped({ ...scoped, weapon: "pistol" }, 100)).toBe(false);
    expect(isScoped({ ...scoped, scopedSince: 0 }, 100)).toBe(false);
  });

  it("falls in a burst, in the same pattern every time: up, then to the sides", () => {
    const burst = (gun: GunId) => {
      const profile = GUNS_3D[gun];
      let state = { recoil: 0, fireReadyAt: 0 };
      return Array.from({ length: 20 }, (_, i) => {
        const tick = 100 + i * profile.fireIntervalTicks;
        state = { recoil: recoilAt(profile, state, tick), fireReadyAt: tick + profile.fireIntervalTicks };
        return { ...recoilOffset3d(gun, state.recoil), recoil: state.recoil };
      });
    };
    const smg = burst("smg");
    expect(smg).toEqual(burst("smg"));
    expect(smg[0]).toEqual({ yaw: 0, pitch: 0, recoil: 0 });
    smg.slice(1).forEach(({ pitch, recoil }, i) => {
      expect(pitch).toBeGreaterThanOrEqual(smg[i]!.pitch);
      expect(recoil).toBeGreaterThan(smg[i]!.recoil - 1e-9);
    });
    expect(Math.max(...smg.map((s) => s.yaw))).toBeGreaterThan(0.02);
    expect(smg[7]!.pitch).toBeGreaterThan(0.02);
    // The shotgun and the sniper fire too slowly for it.
    for (const gun of ["shotgun", "sniper"] as const) for (const { yaw, pitch } of burst(gun)) expect(Math.abs(yaw) + pitch).toBe(0);
    // It wears off.
    expect(recoilAt(GUNS_3D.smg, { recoil: 5, fireReadyAt: 104 }, 200)).toBe(0);
  });

  it("starts at the eye", () => expect(eyeOf({ x: 1, y: 2, z: 3 })).toEqual({ x: 1, y: 2 + EYE_HEIGHT, z: 3 }));
});
