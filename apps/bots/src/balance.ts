/**
 * Matches between bots without a server, to compare the weapons (S7-T11). A match runs
 * on game-core and bot-brain with the server's order of steps, and depends only on its
 * seed: the same options always give the same report.
 */
import { BOT_DIFFICULTIES, createBotMemory, decide, type BotDifficulty, type BotDifficultyName, type BotMemory } from "@arena/bot-brain";
import {
  ACTION_FIRE,
  LASER_DAMAGE,
  ARENA_3D,
  GUNS_3D,
  WEAPON_IDS,
  addPlayer,
  advanceBullets,
  castLaser,
  checkMatchEnd,
  clearBullets,
  createState,
  damagePlayer,
  fireGun,
  hitboxOf,
  standings,
  startMatch,
  stepWithActions,
  updateMatch,
  type BulletEnd,
  type GameState,
  type GunId,
  type PlayerInput,
  type Map3d,
  type Standing,
  type WeaponId,
} from "@pragyan0000/arena-game-core";
import { playMatch3d } from "./match3d.js";

/** What one player did in a match. */
export interface Performance extends Standing {
  readonly weapon: WeaponId;
  /** Accepted FIRE actions. */
  readonly shots: number;
  /** Reloads it asked for, and those that an empty magazine started. */
  readonly reloads: number;
  /** Lasers and bullets that touched somebody, shielded or not. A shotgun has several bullets per shot. */
  readonly hits: number;
  /** Actions the rules refused. A bot should never ask for one. */
  readonly refused: number;
}

export interface MatchReport {
  readonly state: GameState;
  readonly players: readonly Performance[];
  /** The most bullets in flight at once. */
  readonly peakBullets: number;
}

/** Plays one match to its end, with one bot for each weapon in the list. They start at random places. `watch` sees every tick. */
export function playMatch(seed: number, weapons: readonly WeaponId[], difficulty: BotDifficulty, watch?: (state: GameState) => void): MatchReport {
  let state = createState(seed);
  const memories = new Map<string, BotMemory>();
  const counts = new Map<string, { shots: number; reloads: number; hits: number; refused: number }>();
  weapons.forEach((weapon, i) => {
    const id = `bot-${i + 1}`;
    state = addPlayer(state, id, weapon);
    memories.set(id, createBotMemory(id, seed, difficulty));
    counts.set(id, { shots: 0, reloads: 0, hits: 0, refused: 0 });
  });
  const shooters = new Map<number, string>();
  let peakBullets = 0;
  const landed = (ended: readonly BulletEnd[]) => {
    for (const { id, targetId } of ended) {
      if (targetId !== null) counts.get(shooters.get(id)!)!.hits++;
      shooters.delete(id);
    }
  };

  state = startMatch(state);
  while (!state.match!.end) {
    const inputs = new Map<string, PlayerInput>();
    for (const [id, memory] of memories) {
      const [input, next] = decide(state, memory);
      memories.set(id, next);
      if (input) inputs.set(id, input);
    }
    const before = state.players;
    const { state: moved, actions } = stepWithActions(state, inputs);
    const reloading = new Map(moved.players.filter((p) => p.reloadUntil > 0).map((p) => [p.id, p.reloadUntil]));
    const flown = advanceBullets(moved, before);
    state = flown.state;
    landed(flown.ended);

    // Players are sorted by id, as the server sorts the shots.
    for (const { id, weapon } of moved.players) {
      const result = actions.get(id);
      if (!result) continue;
      const count = counts.get(id)!;
      if (result.onCooldown || result.whileDead) count.refused++;
      if (reloading.has(id) && before.find((p) => p.id === id)!.reloadUntil !== reloading.get(id)) count.reloads++;
      if (!(result.accepted & ACTION_FIRE)) continue;
      count.shots++;
      const shooter = state.players.find((p) => p.id === id)!;
      if (!shooter.alive) continue; // shot in this very tick
      const { aim } = inputs.get(id)!;
      if (weapon === "laser") {
        // A bot sees the last tick, so the server rewinds its laser by one.
        const living = new Set(state.players.filter((p) => p.alive && p.id !== id).map((p) => p.id));
        const hit = castLaser(shooter, aim, before.filter((p) => living.has(p.id)).map(hitboxOf));
        if (hit) count.hits++;
        if (hit) state = damagePlayer(state, hit.id, LASER_DAMAGE, id);
      } else {
        const shot = fireGun(state, id, aim);
        state = shot.state;
        for (const bullet of shot.fired) shooters.set(bullet.id, id);
        landed(shot.ended);
      }
    }
    peakBullets = Math.max(peakBullets, state.guns.bullets.length);
    state = checkMatchEnd(updateMatch(state));
    watch?.(state);
  }
  state = clearBullets(state).state;
  const players = standings(state).map((standing) => ({ ...standing, ...counts.get(standing.id)!, weapon: weapons[Number(standing.id.slice(4)) - 1]! }));
  return { state, players, peakBullets };
}

/** `ffa` is Classic and `fps` the 3D mode. */
export const BALANCE_MODES = ["ffa", "fps"] as const;
export type BalanceMode = (typeof BALANCE_MODES)[number];
/** The weapons of each mode. */
export const WEAPONS_OF: Readonly<Record<BalanceMode, readonly WeaponId[]>> = { ffa: WEAPON_IDS, fps: Object.keys(GUNS_3D) as GunId[] };

export interface BalanceOptions {
  readonly mode: BalanceMode;
  readonly matches: number;
  readonly seed: number;
  /** Bots per match, 5 to 8: with fewer, not every weapon is in every match. */
  readonly players: number;
  readonly difficulty: BotDifficultyName;
  /** For the 3D mode. */
  readonly map?: Map3d;
}
export const BALANCE_DEFAULTS: BalanceOptions = { mode: "ffa", matches: 1000, seed: 1, players: 6, difficulty: "normal" };
/** No weapon, and no spawn point of a 3D map, may win more than this many times its fair share (S7 AC7, provisional: Q-20). */
export const MAX_FAIR_SHARE = 1.5;

export interface WeaponReport {
  readonly weapon: WeaponId;
  /** How often it was played. */
  readonly seats: number;
  /** A win that several players share counts in parts. */
  readonly wins: number;
  /** Its part of all wins. */
  readonly winShare: number;
  /** Its wins divided by those it would have if every player won equally often: 1 is exactly fair. */
  readonly fairShare: number;
  readonly eliminationsPerMatch: number;
  readonly damagePerMatch: number;
  readonly shotsPerMatch: number;
  readonly hitsPerShot: number;
  readonly reloadsPerMatch: number;
}
export interface SpawnReport {
  /** Its place in the map's list. */
  readonly spawn: number;
  readonly seats: number;
  readonly wins: number;
  readonly fairShare: number;
}
export interface BalanceReport {
  readonly options: BalanceOptions;
  readonly weapons: readonly WeaponReport[];
  /** Empty for Classic, where players start at random places. */
  readonly spawns: readonly SpawnReport[];
  readonly refused: number;
  readonly peakBullets: number;
  readonly meanSeconds: number;
  readonly balanced: boolean;
}

/** The weapons of one match: all of the mode in turn, starting with another one each time, so that every weapon gets every place equally often. */
export function mixedWeapons<W extends WeaponId>(match: number, players: number, weapons: readonly W[]): W[] {
  return Array.from({ length: players }, (_, seat) => weapons[(match + seat) % weapons.length]!);
}

export function runBalance(options: BalanceOptions): BalanceReport {
  const difficulty = BOT_DIFFICULTIES[options.difficulty];
  const totals = new Map(WEAPONS_OF[options.mode].map((weapon) => [weapon, { seats: 0, wins: 0, eliminations: 0, damage: 0, shots: 0, hits: 0, reloads: 0 }]));
  const map = options.map ?? ARENA_3D;
  const spawns = options.mode === "fps" ? map.spawns.map((_, spawn) => ({ spawn, seats: 0, wins: 0 })) : [];
  let refused = 0;
  let peakBullets = 0;
  let ticks = 0;
  for (let match = 0; match < options.matches; match++) {
    const seed = options.seed + match;
    const report = options.mode === "fps" ? playMatch3d(seed, mixedWeapons(match, options.players, WEAPONS_OF.fps as readonly GunId[]), difficulty, undefined, map) : playMatch(seed, mixedWeapons(match, options.players, WEAPON_IDS), difficulty);
    if ("peakBullets" in report) peakBullets = Math.max(peakBullets, report.peakBullets);
    ticks += report.state.match!.end!.tick;
    const winners = report.players.filter((p) => p.placement === 1).length;
    for (const p of report.players) {
      const total = totals.get(p.weapon)!;
      total.seats++;
      if (p.placement === 1) total.wins += 1 / winners;
      if ("spawn" in p) {
        const start = spawns[p.spawn]!;
        start.seats++;
        if (p.placement === 1) start.wins += 1 / winners;
      }
      total.eliminations += p.eliminations;
      total.damage += p.damageDealt;
      total.shots += p.shots;
      total.hits += p.hits;
      total.reloads += p.reloads;
      refused += p.refused;
    }
  }
  const weapons = [...totals].map(([weapon, t]): WeaponReport => ({
    weapon,
    seats: t.seats,
    wins: t.wins,
    winShare: t.wins / options.matches,
    fairShare: t.seats === 0 ? 0 : (t.wins / t.seats) * options.players,
    eliminationsPerMatch: t.eliminations / t.seats,
    damagePerMatch: t.damage / t.seats,
    shotsPerMatch: t.shots / t.seats,
    hitsPerShot: t.hits / t.shots,
    reloadsPerMatch: t.reloads / t.seats,
  }));
  const starts = spawns.map((s): SpawnReport => ({ ...s, fairShare: s.seats === 0 ? 0 : (s.wins / s.seats) * options.players }));
  return { options, weapons, spawns: starts, refused, peakBullets, meanSeconds: ticks / options.matches / 30, balanced: [...weapons, ...starts].every((w) => w.fairShare <= MAX_FAIR_SHARE) };
}
