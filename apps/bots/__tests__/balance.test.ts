/** The balance run (S7-T11). The report itself comes from `pnpm balance`; here a small one shows that it can be trusted. */
import { BOT_DIFFICULTIES } from "@arena/bot-brain";
import { MAPS_3D, WEAPON_IDS, hashState } from "@pragyan0000/arena-game-core";
import { describe, expect, it } from "vitest";
import { MAX_FAIR_SHARE, mixedWeapons, playMatch, runBalance } from "../src/balance.js";

describe("the balance run", () => {
  it("plays the same match again from the same seed, and another from another", () => {
    const play = (seed: number) => playMatch(seed, mixedWeapons(seed, 6, WEAPON_IDS), BOT_DIFFICULTIES.normal);
    expect(play(3)).toEqual(play(3));
    expect(hashState(play(3).state)).not.toBe(hashState(play(4).state));
  });

  it("gives every weapon every place equally often", () => {
    const seats = Array.from({ length: 10 }, (_, match) => mixedWeapons(match, 6, WEAPON_IDS));
    for (const weapon of WEAPON_IDS) for (let seat = 0; seat < 6; seat++) expect(seats.filter((s) => s[seat] === weapon)).toHaveLength(2);
  });

  it("adds up, and shows bots that use, hit with and reload all five weapons without ever breaking a rule (R80-10-00)", { timeout: 30_000 }, () => {
    const { weapons, refused, peakBullets } = runBalance({ mode: "ffa", matches: 50, seed: 9_000, players: 6, difficulty: "normal" });
    expect(weapons.map((w) => [w.weapon, w.seats])).toEqual(WEAPON_IDS.map((id) => [id, 60]));
    expect(weapons.reduce((sum, w) => sum + w.wins, 0)).toBeCloseTo(50, 6);
    expect(weapons.reduce((sum, w) => sum + w.fairShare, 0)).toBeCloseTo(5, 6);
    expect(refused).toBe(0);
    expect(peakBullets).toBeGreaterThan(5);
    for (const w of weapons) {
      expect(w.hitsPerShot).toBeGreaterThan(0.1);
      expect(w.damagePerMatch).toBeGreaterThan(50);
      if (w.weapon === "laser") expect(w.reloadsPerMatch).toBe(0);
      else expect(w.reloadsPerMatch).toBeGreaterThan(0.2);
    }
    expect(MAX_FAIR_SHARE).toBe(1.5);
  });

  it.each([...MAPS_3D])("knows the 3D mode too: on $name none of its four guns is far too strong (S9-T04, S10-T14)", { timeout: 60_000 }, (map) => {
    const { weapons, spawns, refused } = runBalance({ mode: "fps", map, matches: 100, seed: 9_000, players: 6, difficulty: "normal" });
    expect(weapons.map((w) => [w.weapon, w.seats])).toEqual(["pistol", "smg", "shotgun", "sniper"].map((gun) => [gun, 150]));
    expect(refused).toBe(0);
    // Within what chance does to 100 matches. `pnpm balance` with 1000 of them applies MAX_FAIR_SHARE.
    for (const w of weapons) expect(w.fairShare).toBeGreaterThan(0.4);
    for (const w of weapons) expect(w.fairShare).toBeLessThan(1.8);
    expect(spawns.map((s) => s.spawn)).toEqual(map.spawns.map((_, i) => i));
    expect(spawns.reduce((sum, s) => sum + s.seats, 0)).toBe(600);
    expect(spawns.reduce((sum, s) => sum + s.wins, 0)).toBeCloseTo(100, 6);
  });
});
