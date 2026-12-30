/** Whole matches between bots in the 3D mode (S8-T11, S8 AC1, AC2). */
import { BOT_DIFFICULTIES } from "@arena/bot-brain";
import { ARENA_3D, CITADEL, PLAYER_SPEED, hashState3d, type GunId, type Map3d, type PlayerState3d } from "@pragyan0000/arena-game-core";
import { describe, expect, it } from "vitest";
import { playMatch3d } from "../src/match3d.js";

const GUNS = ["pistol", "smg", "shotgun", "sniper"] as const;
const mixed = (match: number): GunId[] => Array.from({ length: 6 }, (_, i) => GUNS[(match + i) % 4]!);

/** The solids a player's upright axis is inside of, seen without the code that moves players. Ramps are left out: their top is not flat. */
const inside = ({ x, y, z }: PlayerState3d, map: Map3d = ARENA_3D) => map.solids.filter((s) => s.kind !== "ramp" && x > s.min.x && x < s.max.x && z > s.min.z && z < s.max.z && y + 1 > s.min.y && y < s.max.y);

describe("a 3D match between bots", () => {
  it("is played to its end with all four guns, the pickups and the zone, by the rules, and without anybody getting through anything", { timeout: 60_000 }, () => {
    const total = Object.fromEntries(GUNS.map((gun) => [gun, { shots: 0, hits: 0, damage: 0, reloads: 0 }])) as Record<GunId, { shots: number; hits: number; damage: number; reloads: number }>;
    let collected = 0;
    let shrinks = 0;
    let fell = 0;
    let fastest = 0;
    const heights = new Set<number>();
    for (let match = 0; match < 25; match++) {
      let last = new Map<string, PlayerState3d>();
      const { state, players } = playMatch3d(100 + match, mixed(match), BOT_DIFFICULTIES.normal, (now) => {
        for (const p of now.players) {
          if (inside(p).length > 0) throw new Error(`inside a solid: ${JSON.stringify(p)}`);
          if (p.y < -1) fell++;
          if (p.alive && p.grounded) heights.add(Math.round(p.y / 10) * 10);
          const before = last.get(p.id);
          // Being pushed by others comes on top of their own speed.
          if (before) fastest = Math.max(fastest, Math.hypot(p.x - before.x, p.z - before.z));
        }
        last = new Map(now.players.map((p) => [p.id, p]));
      });
      expect(state.match!.end!.reason).toMatch(/^(elimination|time)$/);
      collected += state.match!.nextPickupId - 1 - 5;
      if (state.match!.zone.radius < 1_000) shrinks++;
      for (const p of players) {
        expect(p.refused).toBe(0);
        const sum = total[p.weapon as GunId];
        sum.shots += p.shots;
        sum.hits += p.hits;
        sum.damage += p.damageDealt;
        sum.reloads += p.reloads;
      }
    }
    for (const gun of GUNS) for (const count of Object.values(total[gun])) expect(count).toBeGreaterThan(0);
    expect(collected).toBeGreaterThan(0);
    expect(shrinks).toBeGreaterThan(0);
    expect(fell).toBe(0);
    expect(fastest).toBeLessThan(5 * PLAYER_SPEED);
    for (const height of [0, 50, 100, 120]) expect(heights).toContain(height);
  });

  it("is played to its end on Citadel by 8 bots, who fight in every part of it (S10 AC6)", { timeout: 60_000 }, () => {
    const parts = new Set<string>();
    const wins = new Map<string, number>();
    for (let match = 0; match < 12; match++) {
      const guns = Array.from({ length: 8 }, (_, i): GunId => GUNS[(match + i) % 4]!);
      const still = new Map<string, { x: number; z: number; ticks: number }>();
      const watch = (now: { readonly players: readonly PlayerState3d[] }) => {
        for (const p of now.players) {
          if (inside(p, CITADEL).length > 0) throw new Error(`inside a solid: ${JSON.stringify(p)}`);
          if (p.y < -1) throw new Error(`fell out: ${JSON.stringify(p)}`);
          if (!p.alive) continue;
          parts.add(`${Math.floor((3 * p.x) / CITADEL.width)},${Math.floor((3 * p.z) / CITADEL.depth)}`);
          const last = still.get(p.id);
          const ticks = last && Math.hypot(p.x - last.x, p.z - last.z) < 1 ? last.ticks + 1 : 0;
          if (ticks > 90) throw new Error(`stuck: ${JSON.stringify(p)}`);
          still.set(p.id, { x: p.x, z: p.z, ticks });
        }
      };
      const { state, players } = playMatch3d(300 + match, guns, BOT_DIFFICULTIES.normal, watch, CITADEL);
      expect(state.match!.end!.reason).toMatch(/^(elimination|time)$/);
      for (const p of players) {
        expect(p.refused).toBe(0);
        if (p.placement === 1) wins.set(p.weapon, (wins.get(p.weapon) ?? 0) + 1);
      }
    }
    expect(parts.size).toBe(9);
    expect(wins.size).toBeGreaterThan(1);
  });

  it("is the same again from the same seed, and another from another", () => {
    const play = (seed: number) => hashState3d(playMatch3d(seed, mixed(0), BOT_DIFFICULTIES.normal).state);
    expect(play(3)).toBe(play(3));
    expect(play(3)).not.toBe(play(4));
  });
});
