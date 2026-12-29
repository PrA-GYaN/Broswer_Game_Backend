/** The 3D map, players and bullets in it (Sprint 8, first part). */
import { describe, expect, it } from "vitest";
import {
  ACTION_JUMP,
  ARENA_3D,
  EYE_HEIGHT,
  GUNS_3D,
  JUMP_SPEED,
  MAX_FALL_SPEED,
  MAX_PITCH,
  PLAYER_HEIGHT,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  advanceBullets3d,
  createWorld3d,
  fireGun3d,
  hasFallenOut,
  moveBody,
  nextRandom,
  separateBodies,
  spawnBody,
  type Body,
  type Bullet3d,
  type BulletEnd3d,
  type GunId,
  type Map3d,
  type MapSolid,
  type PlayerInput3d,
  type RngState,
  type Vec3,
} from "../src/index.js";

const arena = createWorld3d(ARENA_3D);
const block = (x: [number, number], y: [number, number], z: [number, number]): MapSolid => ({ kind: "wall", min: { x: x[0], y: y[0], z: z[0] }, max: { x: x[1], y: y[1], z: z[1] } });
const FLOOR = block([-5000, 5000], [-10, 0], [-5000, 5000]);
const worldOf = (...solids: MapSolid[]) => createWorld3d({ ...ARENA_3D, solids } satisfies Map3d);

const body = (at: Partial<Body> = {}): Body => ({ id: "a", x: 0, y: 0.03125, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, grounded: true, ...at });
const input = (x = 0, z = 0, extra: Partial<PlayerInput3d> = {}): PlayerInput3d => ({ move: { x, z }, yaw: 0, pitch: 0, actions: 0, ...extra });
const JUMP = { actions: ACTION_JUMP };

function run(world: ReturnType<typeof createWorld3d>, start: Body, ticks: number, held: PlayerInput3d): Body[] {
  const path = [start];
  for (let i = 0; i < ticks; i++) path.push(moveBody(world, path.at(-1)!, held));
  return path;
}

/** How high a solid is at this place, on its own: written without the planes that the code uses. */
function topAt(solid: MapSolid, x: number, z: number): number {
  const { min, max } = solid;
  if (solid.kind !== "ramp") return max.y;
  const part = { "+x": (x - min.x) / (max.x - min.x), "-x": (max.x - x) / (max.x - min.x), "+z": (z - min.z) / (max.z - min.z), "-z": (max.z - z) / (max.z - min.z) }[solid.rises];
  return min.y + Math.min(1, Math.max(0, part)) * (max.y - min.y);
}
/** Whether a player's body reaches into a solid. The highest point of a ramp below a body is at one of its corners. */
function overlaps(solid: MapSolid, { x, y, z }: Vec3): boolean {
  const { min, max } = solid;
  const r = PLAYER_RADIUS;
  if (x + r <= min.x || x - r >= max.x || z + r <= min.z || z - r >= max.z || y + PLAYER_HEIGHT <= min.y) return false;
  return y < Math.max(...[-r, r].flatMap((dx) => [-r, r].map((dz) => topAt(solid, x + dx, z + dz))));
}
const inside = (at: Vec3) => ARENA_3D.solids.filter((solid) => overlaps(solid, at));

function random(seed: number): () => number {
  let rng: RngState = { seed };
  return () => {
    const [value, next] = nextRandom(rng);
    rng = next;
    return value;
  };
}

describe("the 3D map", () => {
  it("has 8 spawn points on the ground, clear of everything and of each other", () => {
    expect(ARENA_3D.spawns).toHaveLength(8);
    const bodies = ARENA_3D.spawns.map((_, i) => spawnBody(arena, `p${i}`, i));
    for (const at of bodies) {
      expect(inside(at)).toEqual([]);
      expect(moveBody(arena, at, input())).toMatchObject({ x: at.x, y: at.y, z: at.z, grounded: true });
    }
    expect(separateBodies(arena, bodies)).toEqual(bodies);
    expect(spawnBody(arena, "p8", 8)).toEqual({ ...bodies[0], id: "p8" });
  });

  it("is plain data, with every kind of shape, the same from both sides, and ramps that can be walked", () => {
    expect(JSON.parse(JSON.stringify(ARENA_3D))).toEqual(ARENA_3D);
    expect(new Set(ARENA_3D.solids.map((s) => s.kind))).toEqual(new Set(["floor", "wall", "crate", "platform", "ramp"]));
    const { width, depth, solids } = ARENA_3D;
    const corners = (turn: boolean) =>
      solids.map(({ min, max }) => (turn ? [width - max.x, min.y, depth - max.z, width - min.x, max.y, depth - min.z] : [min.x, min.y, min.z, max.x, max.y, max.z]).join()).sort();
    expect(corners(true)).toEqual(corners(false));
    for (const { kind, min, max } of solids) {
      expect(max.x > min.x && max.y > min.y && max.z > min.z).toBe(true);
      if (kind === "ramp") expect((max.y - min.y) / Math.max(max.x - min.x, max.z - min.z)).toBeLessThanOrEqual(1);
    }
  });
});

describe("moving", () => {
  const flat = worldOf(FLOOR);

  it("runs at PLAYER_SPEED in every direction, whatever the input asks for", () => {
    expect(moveBody(flat, body(), input(1))).toMatchObject({ x: PLAYER_SPEED, z: 0, vx: PLAYER_SPEED, vy: 0, grounded: true });
    for (const [x, z] of [[1, 1], [1000, -1000], [Number.MAX_VALUE, 1]] as const) {
      const { vx, vz } = moveBody(flat, body(), input(x, z));
      expect(Math.sqrt(vx * vx + vz * vz)).toBeLessThanOrEqual(PLAYER_SPEED + 1e-9);
    }
    expect(moveBody(flat, body(), input(0.5))).toMatchObject({ x: PLAYER_SPEED / 2 });
  });

  it("ignores values that are not numbers, and limits the aim", () => {
    const start = body({ yaw: 1, pitch: 0.5 });
    expect(moveBody(flat, start, { move: { x: NaN, z: Infinity }, yaw: NaN, pitch: -Infinity, actions: 0 })).toEqual(start);
    expect(moveBody(flat, start, input(0, 0, { yaw: 99, pitch: 99 }))).toMatchObject({ yaw: Math.PI, pitch: MAX_PITCH });
    expect(moveBody(flat, start, input(0, 0, { yaw: -99, pitch: -99 }))).toMatchObject({ yaw: -Math.PI, pitch: -MAX_PITCH });
  });

  it("jumps 55 high, lands again, and can't jump in the air", () => {
    const once = [body(), ...run(flat, moveBody(flat, body(), input(0, 0, JUMP)), 30, input())];
    expect(Math.max(...once.map((b) => b.y))).toBeCloseTo((JUMP_SPEED * (JUMP_SPEED - 1)) / 2, 1);
    const airborne = once.filter((b) => !b.grounded).length;
    expect(once.at(-1)).toMatchObject({ grounded: true, vy: 0, y: once[0]!.y });
    // Holding the key: never higher, and a new jump only after landing.
    const held = run(flat, body(), 60, input(0, 0, JUMP));
    expect(Math.max(...held.map((b) => b.y))).toBe(Math.max(...once.map((b) => b.y)));
    expect(held.filter((b) => b.grounded).length).toBe(1 + Math.floor(60 / (airborne + 1)));
  });

  it("falls ever faster up to MAX_FALL_SPEED, and lands on a thin floor from any height", () => {
    const thin = worldOf(block([-100, 100], [0, 1], [-100, 100]));
    for (let height = 2; height < 2000; height += 7.3) {
      const path = run(thin, body({ y: height, grounded: false }), 100, input());
      expect(Math.min(...path.map((b) => b.vy))).toBeGreaterThanOrEqual(-MAX_FALL_SPEED);
      expect(path.at(-1)).toMatchObject({ grounded: true, vy: 0 });
      expect(path.at(-1)!.y).toBeCloseTo(1, 1);
    }
  });

  it("hits its head below a platform, falls back down and never ends up above it", () => {
    const low = worldOf(FLOOR, block([-100, 100], [100, 120], [-100, 100]));
    const path = run(low, body(), 40, input(0, 0, JUMP));
    const highest = Math.max(...path.map((b) => b.y));
    expect(highest + PLAYER_HEIGHT).toBeLessThan(100);
    expect(highest + PLAYER_HEIGHT).toBeGreaterThan(99.9);
    expect(path.filter((b) => b.grounded).length).toBeGreaterThan(3);
  });

  it("slides along a wall, and stops in a corner", () => {
    const corner = worldOf(FLOOR, block([100, 101], [0, 200], [-500, 500]), block([-500, 500], [0, 200], [300, 301]));
    const path = run(corner, body(), 60, input(1, 1));
    expect(path[20]!.x).toBeCloseTo(100 - PLAYER_RADIUS, 1);
    expect(path[20]!.vz).toBeCloseTo(PLAYER_SPEED / Math.SQRT2, 5);
    expect(path.at(-1)!.z).toBeCloseTo(300 - PLAYER_RADIUS, 1);
    expect(path.at(-1)).toMatchObject({ vx: 0, vz: 0, grounded: true });
  });

  it("walks across the seam between two blocks without a stop", () => {
    const seams = worldOf(...Array.from({ length: 20 }, (_, i) => block([i * 50 - 100, i * 50 - 50], [-10, 0], [-100, 100])));
    for (const b of run(seams, body(), 60, input(1)).slice(1)) expect(b).toMatchObject({ vx: PLAYER_SPEED, grounded: true });
  });

  it.each([["+x", 1, 0], ["-x", -1, 0], ["+z", 0, 1], ["-z", 0, -1]] as const)("walks up a ramp that rises to %s and down again at full speed, on the ground all the time", (rises, x, z) => {
    const along = (from: number, to: number): [number, number] => (x + z > 0 ? [from, to] : [-to, -from]);
    const across: [number, number] = [-100, 100];
    const spot = (from: number, to: number, y: [number, number]) => (x !== 0 ? block(along(from, to), y, across) : block(across, y, along(from, to)));
    const world = worldOf(FLOOR, { ...spot(100, 300, [0, 100]), kind: "ramp", rises }, spot(300, 500, [0, 100]));
    const up = run(world, body(), 40, input(x, z));
    const down = run(world, up.at(-1)!, 40, input(-x, -z));
    for (const b of [...up.slice(1), ...down.slice(1)]) {
      expect(b.grounded).toBe(true);
      expect(Math.abs(b.vx + b.vz)).toBeCloseTo(PLAYER_SPEED, 5);
    }
    expect(up.at(-1)!.y).toBeCloseTo(100, 1);
    expect(down.at(-1)!.y).toBeCloseTo(0, 1);
  });

  it("stays put on a ramp, also after falling on it, and slides along a wall on it", () => {
    const ramp: MapSolid = { ...block([0, 400], [0, 200], [-200, 200]), kind: "ramp", rises: "+x" };
    const world = worldOf(FLOOR, ramp, block([0, 400], [0, 400], [50, 60]));
    const landed = run(world, body({ x: 200, y: 400, grounded: false, vy: -30 }), 30, input()).at(-1)!;
    expect(landed).toMatchObject({ x: 200, grounded: true });
    expect(moveBody(world, landed, input())).toEqual(landed);
    const path = run(world, landed, 12, input(1, 1));
    expect(path.at(-1)!.z).toBeCloseTo(50 - PLAYER_RADIUS, 1);
    expect(path.at(-1)!.x).toBeGreaterThan(260);
    expect(path.at(-1)!.y).toBeGreaterThan(landed.y + 30);
  });

  it("is not lifted by a wall across a ramp", () => {
    const world = worldOf(FLOOR, { ...block([0, 400], [0, 200], [-200, 200]), kind: "ramp", rises: "+x" }, block([200, 210], [0, 400], [-200, 200]));
    // The front of the body stands on the slope, at half of x.
    for (const b of run(world, body({ x: -40 }), 60, input(1, 0.2))) expect(b.y).toBeLessThanOrEqual(Math.max(0, (b.x + PLAYER_RADIUS) / 2) + 0.1);
  });

  it("stops where a ramp goes too low under a platform", () => {
    const world = worldOf(FLOOR, { ...block([0, 400], [0, 200], [-200, 200]), kind: "ramp", rises: "+x" }, block([0, 400], [150, 160], [-200, 200]));
    const end = run(world, body({ x: -40 }), 60, input(1)).at(-1)!;
    expect(end).toMatchObject({ vx: 0, grounded: true });
    expect(end.y + PLAYER_HEIGHT).toBeCloseTo(150, 0);
  });

  it("gets on a crate only with a jump, and falls off its edge", () => {
    const crate = worldOf(FLOOR, block([100, 150], [0, 50], [-50, 50]));
    expect(run(crate, body(), 40, input(1)).at(-1)!.x).toBeCloseTo(100 - PLAYER_RADIUS, 1);
    const path = run(crate, body({ x: 40 }), 40, input(1, 0, JUMP));
    expect(path.some((b) => b.grounded && Math.abs(b.y - 50) < 0.1)).toBe(true);
    expect(path.at(-1)!.x).toBeGreaterThan(200);
  });

  it("falls out of the map through the gap in the outer wall", () => {
    const path = run(arena, body({ x: 60, z: 580 }), 60, input(-1));
    expect(path.map((b) => hasFallenOut(arena, b))).toContain(true);
    expect(hasFallenOut(arena, path[0]!)).toBe(false);
  });

  it("can leave a solid it is stuck in, but not go deeper", () => {
    const world = worldOf(FLOOR, block([0, 100], [0, 200], [-100, 100]));
    const stuck = body({ x: -10 });
    expect(moveBody(world, stuck, input(1)).x).toBe(-10);
    expect(moveBody(world, stuck, input(-1)).x).toBe(-20);
  });
});

describe("players in each other's way", () => {
  const flat = worldOf(FLOOR);

  it("are pushed apart, half each, also from the same spot", () => {
    const [a, b] = separateBodies(flat, [body({ x: 0 }), body({ id: "b", x: 36 })]);
    expect([a!.x, b!.x]).toEqual([-2, 38]);
    const [c, d] = separateBodies(flat, [body(), body({ id: "b" })]);
    expect(d!.x - c!.x).toBeCloseTo(2 * PLAYER_RADIUS);
  });

  it("don't touch when one is above the other, and slip off a head they fall on", () => {
    const above = [body(), body({ id: "b", x: 5, y: PLAYER_HEIGHT + 1, grounded: false })];
    expect(separateBodies(flat, above)).toEqual(above);
    let both = above;
    for (let i = 0; i < 40; i++) both = separateBodies(flat, both.map((b) => moveBody(flat, b, input())));
    expect(both.every((b) => b.grounded && b.y < 0.1)).toBe(true);
    expect(Math.abs(both[1]!.x - both[0]!.x)).toBeGreaterThanOrEqual(2 * PLAYER_RADIUS - 1e-6);
  });

  it("are not pushed into a wall", () => {
    const wall = worldOf(FLOOR, block([20.03125, 30], [0, 200], [-100, 100]));
    const [a, b] = separateBodies(wall, [body({ x: 0 }), body({ id: "b", x: -10 })]);
    expect(a!.x).toBe(0);
    expect(b!.x).toBeLessThan(-29);
  });
});

describe("nothing goes through the map", () => {
  it("8 players running, jumping, falling and pushing each other for 100 s never reach into a solid", () => {
    const draw = random(7);
    let bodies = ARENA_3D.spawns.map((_, i) => spawnBody(arena, `p${i}`, i));
    const held = bodies.map(() => input());
    const visited = new Set<number>();
    for (let t = 0; t < 3_000; t++) {
      const before = bodies;
      bodies = bodies.map((b, i) => {
        if (draw() < 0.05) held[i] = input(draw() * 2 - 1, draw() * 2 - 1, draw() < 0.6 ? JUMP : {});
        // Now and then somewhere else, at the highest speed there is, in the clear air over the map.
        if (draw() < 0.01) return { ...b, x: 30 + draw() * 1540, y: 210 + draw() * 300, z: 30 + draw() * 1140, vy: -MAX_FALL_SPEED, grounded: false };
        return hasFallenOut(arena, b) ? spawnBody(arena, b.id, i) : moveBody(arena, b, held[i]!);
      });
      bodies = separateBodies(arena, bodies);
      for (const [i, b] of bodies.entries()) {
        const reached = inside(b);
        if (reached.length > 0) expect.fail(`tick ${t}: ${JSON.stringify(b)} is inside ${JSON.stringify(reached)}`);
        // From above the floor to below it only beside it, in the gaps. From there they can move on under the floor.
        const overFloor = (at: Vec3) => at.x > -PLAYER_RADIUS && at.x < ARENA_3D.width + PLAYER_RADIUS;
        if (b.y < 0 && before[i]!.y >= 0 && overFloor(b) && overFloor(before[i]!)) expect.fail(`tick ${t}: ${JSON.stringify(b)} fell through the floor`);
        if (b.grounded) visited.add(Math.round(b.y));
      }
    }
    // They did get on crates (50), high ground (100) and the bridge (120).
    for (const y of [0, 50, 100, 120]) expect(visited).toContain(y);
  });

  it("a fall is never faster than MAX_FALL_SPEED, and a bullet at 100 times the highest speed still stops at a thin wall", () => {
    const thin = worldOf(FLOOR, block([500, 501], [0, 200], [-500, 500]));
    // Falling is the only speed that a player's state carries from one tick to the next.
    const floor = worldOf(block([-50, 50], [0, 1], [-50, 50]));
    expect(run(floor, body({ y: 30, vy: -100 * MAX_FALL_SPEED, grounded: false }), 1, input()).at(-1)!.y).toBeCloseTo(1, 1);
    const fast: Bullet3d = { id: 1, shooterId: "a", weapon: "sniper", x: 0, y: 50, z: 0, vx: 7500, vy: 0, vz: 0, travelled: 0 };
    expect(advanceBullets3d(thin, [fast], [], []).ended).toMatchObject([{ reason: "wall", x: 500 }]);
  });

  it("bullets fired in all directions never cross a solid", () => {
    const draw = random(11);
    const hits = (from: Vec3, to: Vec3) => {
      // Sampled every unit, independently of the planes.
      const length = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
      for (let d = 1; d < length - 1; d++) {
        const at = { x: from.x + ((to.x - from.x) * d) / length, y: from.y + ((to.y - from.y) * d) / length, z: from.z + ((to.z - from.z) * d) / length };
        if (ARENA_3D.solids.some((s) => at.x > s.min.x && at.x < s.max.x && at.z > s.min.z && at.z < s.max.z && at.y > s.min.y && at.y < topAt(s, at.x, at.z) - 1e-6)) return at;
      }
      return null;
    };
    const reasons = new Map<string, number>();
    for (let i = 0; i < 400; i++) {
      const shooter = { ...spawnBody(arena, "a", i), yaw: (draw() * 2 - 1) * Math.PI, pitch: (draw() - 0.5) * 0.6 };
      let flying: Bullet3d[] = fireGun3d(shooter, "sniper", 0, { seed: i }, i).fired;
      while (flying.length > 0) {
        const from = flying[0]!;
        const next = advanceBullets3d(arena, flying, [], []);
        const to = next.flying[0] ?? next.ended[0]!;
        if (hits(from, to)) expect.fail(`bullet ${i} went through something between ${JSON.stringify(from)} and ${JSON.stringify(to)}`);
        for (const { reason } of next.ended) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
        flying = next.flying;
      }
    }
    expect(reasons.get("wall")).toBeGreaterThan(200);
    expect(reasons.get("range")).toBeGreaterThan(0);
  });
});

describe("bullets", () => {
  const open = worldOf(block([-5000, 5000], [-5000, -4990], [-5000, 5000]));
  /** Flies until it ends, against players who stand still. Without spread. */
  function shoot(weapon: GunId, pitch: number, targets: Body[] = [], world = open): { path: Vec3[]; end: BulletEnd3d } {
    const { speed } = GUNS_3D[weapon];
    let flying: Bullet3d[] = [{ id: 1, shooterId: "a", weapon, x: 0, y: EYE_HEIGHT, z: 0, vx: Math.cos(pitch) * speed, vy: Math.sin(pitch) * speed, vz: 0, travelled: 0 }];
    const path: Vec3[] = [];
    for (;;) {
      path.push(flying[0]!);
      const next = advanceBullets3d(world, flying, targets, targets);
      if (next.ended[0]) return { path, end: next.ended[0] };
      flying = next.flying;
    }
  }

  it("slow down and drop further with every tick, and end at the gun's range", () => {
    for (const weapon of ["pistol", "smg", "shotgun", "sniper"] as const) {
      const { path, end } = shoot(weapon, 0);
      const steps = path.slice(1).map((p, i) => ({ dx: p.x - path[i]!.x, dy: p.y - path[i]!.y }));
      for (const [i, step] of steps.slice(1).entries()) {
        expect(step.dx).toBeLessThan(steps[i]!.dx);
        expect(step.dy).toBeLessThan(steps[i]!.dy);
      }
      expect(end).toMatchObject({ reason: "range", targetId: null, damage: 0 });
      expect(end.x).toBeGreaterThan(GUNS_3D[weapon].range * 0.95);
      expect(end.x).toBeLessThan(GUNS_3D[weapon].range);
      expect(EYE_HEIGHT - end.y).toBeGreaterThan(20);
    }
  });

  it.each(["pistol", "sniper"] as const)("from a %s only reach a distant target when aimed above it", (weapon) => {
    const distance = GUNS_3D[weapon].range - 30;
    const target = body({ id: "b", x: distance });
    const at = (height: number) => Math.atan2(height - EYE_HEIGHT, distance);
    // At the middle of the body, it flies past below. Close up the same aim hits.
    expect(shoot(weapon, at(PLAYER_HEIGHT / 2), [target]).end.reason).toBe("range");
    expect(shoot(weapon, at(PLAYER_HEIGHT / 2), [body({ id: "b", x: 200 })]).end.reason).toBe("hit");
    expect(shoot(weapon, at(PLAYER_HEIGHT + 25), [target]).end).toMatchObject({ reason: "hit", targetId: "b" });
  });

  it("hit the body: not above the head, not beside it, not past its round ends", () => {
    const at = (y: number, z = 0) => {
      const bullet: Bullet3d = { id: 1, shooterId: "a", weapon: "pistol", x: -30, y, z, vx: 60, vy: 0, vz: 0, travelled: 0 };
      return advanceBullets3d(open, [bullet], [body({ id: "b", y: 0 })], []).ended[0]?.x;
    };
    expect(at(45)).toBeCloseTo(-PLAYER_RADIUS);
    expect(at(45, 19)).toBeCloseTo(-Math.sqrt(400 - 361));
    expect(at(45, 21)).toBeUndefined();
    expect(at(89)).toBeCloseTo(-Math.sqrt(400 - 361));
    expect(at(89, 10)).toBeUndefined();
    expect(at(1)).toBeCloseTo(-Math.sqrt(400 - 361));
    expect(at(91)).toBeUndefined();
    expect(at(-1)).toBeUndefined();
  });

  it("hit from straight above and below, and count a target they start in", () => {
    const vertical = (y: number, vy: number) => advanceBullets3d(open, [{ id: 1, shooterId: "a", weapon: "pistol", x: 0, y, z: 0, vx: 0, vy, vz: 0, travelled: 0 }], [body({ id: "b", y: 0 })], []).ended[0]?.y;
    expect(vertical(110, -40)).toBeCloseTo(PLAYER_HEIGHT);
    expect(vertical(-20, 40)).toBeCloseTo(0);
    expect(vertical(110, 40)).toBeUndefined();
    expect(vertical(50, 40)).toBe(50);
  });

  it("meet a player who crosses the path within the tick, and never the shooter", () => {
    const bullet: Bullet3d = { id: 1, shooterId: "a", weapon: "sniper", x: 0, y: 50, z: 0, vx: 75, vy: 0, vz: 0, travelled: 0 };
    const [before, after] = [body({ id: "b", x: 40, z: -60 }), body({ id: "b", x: 40, z: 60 })];
    expect(advanceBullets3d(open, [bullet], [after], [before]).ended).toMatchObject([{ reason: "hit" }]);
    expect(advanceBullets3d(open, [bullet], [after], []).ended).toEqual([]);
    expect(advanceBullets3d(open, [bullet], [body({ x: 40 })], []).ended).toEqual([]);
  });

  it("stop at what comes first: a wall, or the nearest player", () => {
    const wall = worldOf(block([40, 41], [0, 60], [-100, 100]));
    const fly = (y: number, ...targets: Body[]) =>
      advanceBullets3d(wall, [{ id: 1, shooterId: "a", weapon: "sniper", x: 0, y, z: 0, vx: 75, vy: 0, vz: 0, travelled: 0 }], targets, []).ended[0];
    const behind = body({ id: "b", x: 62 });
    expect(fly(50, behind)).toMatchObject({ reason: "wall", x: 40, targetId: null, damage: 0 });
    expect(fly(61, behind)).toMatchObject({ reason: "hit", targetId: "b" });
    expect(fly(50, behind, body({ id: "c", x: 30 }))).toMatchObject({ reason: "hit", targetId: "c" });
    expect(fly(61, body({ id: "d", x: 70 }), behind)).toMatchObject({ targetId: "b" });
  });

  it("do the damage of their gun, and the sniper less up close", () => {
    expect(shoot("sniper", 0, [body({ id: "b", x: 200 })]).end.damage).toBe(GUNS_3D.sniper.closeDamage);
    expect(shoot("sniper", 0, [body({ id: "b", x: 500 })]).end.damage).toBe(GUNS_3D.sniper.damage);
    expect(shoot("smg", 0, [body({ id: "b", x: 100 })]).end.damage).toBe(GUNS_3D.smg.damage);
  });

  it("leave the eye along the aim, within the spread, from the seeded generator", () => {
    const shooter = body({ x: 5, z: 7, yaw: Math.PI / 2, pitch: 0.4 });
    const { fired, rng } = fireGun3d(shooter, "shotgun", 0, { seed: 3 }, 10);
    expect(fired.map((b) => b.id)).toEqual([10, 11, 12, 13, 14, 15, 16, 17]);
    expect(fireGun3d(shooter, "shotgun", 0, { seed: 3 }, 10)).toEqual({ fired, rng });
    const { spread, speed } = GUNS_3D.shotgun;
    for (const b of fired) {
      expect(b).toMatchObject({ x: 5, y: shooter.y + EYE_HEIGHT, z: 7, shooterId: "a", weapon: "shotgun" });
      expect(Math.hypot(b.vx, b.vy, b.vz)).toBeCloseTo(speed);
      expect(Math.abs(Math.asin(b.vy / speed) - 0.4)).toBeLessThanOrEqual(spread + 1e-9);
      expect(Math.abs(Math.atan2(b.vz, b.vx) - Math.PI / 2)).toBeLessThanOrEqual(spread + 1e-9);
    }
    const wild = fireGun3d(shooter, "pistol", 0.5, { seed: 3 }, 1).fired[0]!;
    const calm = fireGun3d(shooter, "pistol", 0, { seed: 3 }, 1).fired[0]!;
    expect(Math.abs(Math.asin(wild.vy / GUNS_3D.pistol.speed) - 0.4)).toBeGreaterThan(Math.abs(Math.asin(calm.vy / GUNS_3D.pistol.speed) - 0.4));
  });

  it("have no laser in 3D", () => {
    expect(Object.keys(GUNS_3D)).toEqual(["pistol", "smg", "shotgun", "sniper"]);
  });
});

describe("determinism in 3D", () => {
  it("gives the same players and bullets for the same seed and inputs", () => {
    const play = (seed: number) => {
      const draw = random(seed);
      let rng: RngState = { seed };
      let bodies = ARENA_3D.spawns.map((_, i) => spawnBody(arena, `p${i}`, i));
      let bullets: Bullet3d[] = [];
      let nextId = 1;
      const seen: string[] = [];
      for (let t = 0; t < 600; t++) {
        const before = bodies;
        bodies = separateBodies(arena, bodies.map((b) => moveBody(arena, b, input(draw() * 2 - 1, draw() * 2 - 1, { yaw: (draw() * 2 - 1) * Math.PI, pitch: draw() - 0.5, actions: draw() < 0.2 ? ACTION_JUMP : 0 }))));
        bullets = advanceBullets3d(arena, bullets, bodies, before).flying;
        if (t % 5 === 0) {
          for (const b of bodies) {
            const shot = fireGun3d(b, "shotgun", 0, rng, nextId);
            rng = shot.rng;
            nextId += shot.fired.length;
            bullets.push(...shot.fired);
          }
        }
        seen.push(JSON.stringify([bodies, bullets]));
      }
      return seen;
    };
    expect(play(5)).toEqual(play(5));
    expect(play(5).at(-1)).not.toBe(play(6).at(-1));
  });
});
