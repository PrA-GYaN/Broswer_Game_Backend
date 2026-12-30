/** The maps of the 3D mode, and Citadel above all (S10-T01, S10-T02). */
import { describe, expect, it } from "vitest";
import {
  ARENA_3D,
  CITADEL,
  EYE_HEIGHT,
  MAPS_3D,
  MATCH_PICKUPS,
  MATCH_TICKS,
  PICKUP_RESPAWN_TICKS,
  PLAYER_HEIGHT,
  PLAYER_RADIUS,
  ZONE_SHRINK_INTERVAL_TICKS,
  addPlayer3d,
  areaAt,
  createState3d,
  createWorld3d,
  isOutsideZone3d,
  map3dById,
  materialOf,
  nextRandom,
  nextZoneShrink3d,
  startMatch3d,
  trace,
  updateMatch3d,
  zoneAt3d,
  type MapSolid,
  type RngState,
  type Vec3,
} from "../src/index.js";

const citadel = createWorld3d(CITADEL);

/** Whether the box around a player at `at` touches the box around a solid. */
const touches = ({ min, max }: MapSolid, { x, y, z }: Vec3) =>
  x + PLAYER_RADIUS > min.x && x - PLAYER_RADIUS < max.x && z + PLAYER_RADIUS > min.z && z - PLAYER_RADIUS < max.z && y + PLAYER_HEIGHT > min.y && y < max.y;

describe("the list of 3D maps", () => {
  it("finds each by its own id, and nothing by another", () => {
    expect(new Set(MAPS_3D.map(({ id }) => id)).size).toBe(MAPS_3D.length);
    for (const map of MAPS_3D) expect(map3dById(map.id)).toBe(map);
    expect(map3dById("nowhere")).toBeUndefined();
  });

  describe.each(MAPS_3D.map((map) => [map.name, map] as const))("%s", (_, map) => {
    it("has 8 spawn points on the ground, clear of everything", () => {
      expect(map.spawns).toHaveLength(8);
      for (const spawn of map.spawns) {
        expect(map.solids.filter((solid) => touches(solid, spawn))).toEqual([]);
        expect(spawn.y).toBe(0);
      }
    });

    it("has a zone that covers every corner at first and shrinks with every stage of the match", () => {
      expect(isOutsideZone3d(zoneAt3d(map, 0), { x: 0, z: 0 })).toBe(false);
      expect([...map.zoneRadii].sort((a, b) => b - a)).toEqual(map.zoneRadii);
      expect(map.zoneRadii).toHaveLength(MATCH_TICKS / ZONE_SHRINK_INTERVAL_TICKS);
      expect(nextZoneShrink3d(map, 0)!.radius).toBe(map.zoneRadii[1]);
    });

    it("gives the same hits with its lists of near solids as with all of them", () => {
      const world = createWorld3d(map);
      let rng: RngState = { seed: 5 };
      const random = (from: number, to: number) => {
        const [roll, next] = nextRandom(rng);
        rng = next;
        return from + roll * (to - from);
      };
      let hits = 0;
      for (let i = 0; i < 4000; i++) {
        // Outside the map too, and some paths longer than the lists are good for.
        const from = { x: random(-150, map.width + 150), y: random(0, 200), z: random(-150, map.depth + 150) };
        const length = i % 4 === 0 ? 600 : 60;
        const path = { x: random(-length, length), y: random(-60, 60), z: random(-length, length) };
        for (const solids of [world.forPoints, world.forBodies]) {
          const hit = trace(solids, from, path, 0);
          expect(hit).toEqual(trace({ all: solids.all, near: new Map() }, from, path, 0));
          if (hit) hits++;
        }
      }
      expect(hits).toBeGreaterThan(500);
    });
  });
});

describe("Citadel", () => {
  it("is the same from both sides", () => {
    const around = ({ min, max }: MapSolid) => [CITADEL.width - max.x, min.y, CITADEL.depth - max.z, CITADEL.width - min.x, max.y, CITADEL.depth - min.z].join();
    const here = ({ min, max }: MapSolid) => [min.x, min.y, min.z, max.x, max.y, max.z].join();
    const solids = CITADEL.solids.filter(({ kind }) => kind !== "floor");
    expect(solids.map(around).sort()).toEqual(solids.map(here).sort());
  });

  it("has no spawn point that sees another", () => {
    const seen: string[] = [];
    CITADEL.spawns.forEach((a, i) =>
      CITADEL.spawns.forEach((b, j) => {
        const eye = { x: a.x, y: a.y + EYE_HEIGHT, z: a.z };
        const clear = [5, PLAYER_HEIGHT / 2, PLAYER_HEIGHT - 5].some((height) => !trace(citadel.forPoints, eye, { x: b.x - eye.x, y: b.y + height - eye.y, z: b.z - eye.z }, 0));
        if (i !== j && clear) seen.push(`${i} sees ${j}`);
      }),
    );
    expect(seen).toEqual([]);
  });

  it("can't be left: a wall all around, higher than anybody gets", () => {
    for (let along = 10; along < CITADEL.width; along += 20) {
      for (const y of [5, 100, 200]) {
        for (const z of [-1, 1]) expect(trace(citadel.forPoints, { x: along, y, z: z < 0 ? 0.5 : CITADEL.depth - 0.5 }, { x: 0, y: 0, z: 10 * z }, 0)).not.toBeNull();
        if (along < CITADEL.depth) for (const x of [-1, 1]) expect(trace(citadel.forPoints, { x: x < 0 ? 0.5 : CITADEL.width - 0.5, y, z: along }, { x: 10 * x, y: 0, z: 0 }, 0)).not.toBeNull();
      }
    }
  });

  it("has a name for every place outside the buildings", () => {
    for (let x = 20; x < CITADEL.width; x += 40) {
      for (let z = 20; z < CITADEL.depth; z += 40) {
        const built = CITADEL.solids.some((s) => s.max.y > 200 && x >= s.min.x && x <= s.max.x && z >= s.min.z && z <= s.max.z);
        if (!built && !areaAt(CITADEL, { x, z })) throw new Error(`no name at ${x}, ${z}`);
      }
    }
    expect(areaAt(CITADEL, { x: 1500, z: 1200 })).toBe("Court");
    expect(areaAt(ARENA_3D, { x: 10, z: 10 })).toBeUndefined();
  });

  it("is of stone, wood and metal", () => {
    expect(new Set(CITADEL.solids.map(materialOf))).toEqual(new Set(["stone", "wood", "metal"]));
    expect(ARENA_3D.solids.filter((s) => materialOf(s) === "wood")).toEqual(ARENA_3D.solids.filter((s) => s.kind === "crate"));
  });

  it("has pickup places a player can stand on", () => {
    for (const place of CITADEL.pickupPlaces!) {
      const above = trace(citadel.forBodies, { ...place, y: place.y + 1 }, { x: 0, y: -2, z: 0 }, 0);
      expect(above?.at, JSON.stringify(place)).toBeCloseTo(0.5, 5);
    }
  });

  it("puts pickups only there, never two on one place, and has enough of them in the last zone", () => {
    const key = ({ x, y, z }: Vec3) => [x, y, z].join();
    const places = new Set(CITADEL.pickupPlaces!.map(key));
    for (let seed = 0; seed < 30; seed++) {
      const state = startMatch3d(citadel, addPlayer3d(citadel, createState3d(seed), "a", "pistol"));
      const lying = state.match!.pickups.map(key);
      expect(new Set(lying).size).toBe(MATCH_PICKUPS.length);
      for (const place of lying) expect(places).toContain(place);
    }
    const state = startMatch3d(citadel, addPlayer3d(citadel, createState3d(1), "a", "pistol"));
    const tick = state.match!.startTick + MATCH_TICKS - PICKUP_RESPAWN_TICKS;
    const late = updateMatch3d(citadel, { ...state, tick, match: { ...state.match!, pickups: [], respawns: MATCH_PICKUPS.map((kind) => ({ kind, at: tick })) } });
    const { zone, pickups } = late.match!;
    expect(zone.radius).toBe(CITADEL.zoneRadii.at(-1));
    expect(new Set(pickups.map(key)).size).toBe(MATCH_PICKUPS.length);
    for (const pickup of pickups) expect(places).toContain(key(pickup));
    for (const pickup of pickups) expect(isOutsideZone3d(zone, pickup)).toBe(false);
  });
});
