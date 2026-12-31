/**
 * Bots move like people. Everybody else sees them turn and run, so a bot that changes its
 * mind in every tick looks like a bad connection.
 */
import { BOT_DIFFICULTIES } from "@arena/bot-brain";
import { MAPS_3D, TICK_RATE, WEAPON_IDS, type GunId } from "@pragyan0000/arena-game-core";
import { describe, expect, it } from "vitest";
import { mixedWeapons, playMatch } from "../src/balance.js";
import { playMatch3d } from "../src/match3d.js";

/** One player in one tick: where they look and how they run, whatever the mode calls it. */
interface Seen {
  readonly id: string;
  readonly alive: boolean;
  readonly view: number;
  readonly vx: number;
  readonly vy: number;
}
const GUNS_IN_3D: readonly GunId[] = ["pistol", "smg", "shotgun", "sniper"];
/** So many ticks at least between two changes of the way, or it is one that nobody would make. */
const HASTY_TICKS = 5;

/** Counts what the players of many matches do. */
class Watcher {
  #last = new Map<string, Seen & { readonly since: number }>();
  #ticks = 0;
  #hasty = 0;
  /** The largest turn within a tick, in degrees. */
  largestTurn = 0;

  see(tick: number, players: readonly Seen[]): void {
    for (const now of players) {
      const before = this.#last.get(now.id);
      let since = before?.since ?? tick;
      if (before?.alive && now.alive) {
        this.#ticks++;
        this.largestTurn = Math.max(this.largestTurn, degreesBetween(before.view, now.view));
        const [ran, runs] = [Math.hypot(before.vx, before.vy) > 2, Math.hypot(now.vx, now.vy) > 2];
        const turned = ran && runs && degreesBetween(Math.atan2(before.vy, before.vx), Math.atan2(now.vy, now.vx)) > 30;
        if (ran !== runs || turned) {
          if (tick - since < HASTY_TICKS) this.#hasty++;
          since = tick;
        }
      }
      this.#last.set(now.id, { ...now, since });
    }
  }

  nextMatch(): void {
    this.#last = new Map();
  }

  /** Starts, stops and sharp turns that come right after another one, for each player and second. */
  get hastyPerSecond(): number {
    return this.#hasty / (this.#ticks / TICK_RATE);
  }
}
const degreesBetween = (a: number, b: number) => (Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a))) * 180) / Math.PI;

describe("bots move like people", () => {
  it("in Classic", { timeout: 30_000 }, () => {
    const watcher = new Watcher();
    for (let match = 0; match < 30; match++) {
      watcher.nextMatch();
      playMatch(500 + match, mixedWeapons(match, 6, WEAPON_IDS), BOT_DIFFICULTIES.normal, ({ tick, players }) => watcher.see(tick, players.map((p) => ({ ...p, view: p.aim }))));
    }
    expect(watcher.largestTurn).toBeLessThan(24);
    // 7 when they pressed the keys that led best in every tick.
    expect(watcher.hastyPerSecond).toBeLessThan(1.5);
  });

  it.each([...MAPS_3D])("in 3D on $name", { timeout: 60_000 }, (map) => {
    const watcher = new Watcher();
    for (let match = 0; match < 12; match++) {
      watcher.nextMatch();
      playMatch3d(500 + match, mixedWeapons(match, 6, GUNS_IN_3D), BOT_DIFFICULTIES.normal, ({ tick, players }) => watcher.see(tick, players.map((p) => ({ ...p, view: p.yaw, vy: p.vz }))), map);
    }
    expect(watcher.largestTurn).toBeLessThan(24);
    // 1.6 to 2 when they went from square to square and stopped for every single shot.
    expect(watcher.hastyPerSecond).toBeLessThan(1);
  });
});
