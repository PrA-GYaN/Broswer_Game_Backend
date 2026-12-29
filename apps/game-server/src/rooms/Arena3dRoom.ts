/**
 * The room that plays the 3D mode, `fps` (S8-T08 to S8-T10, ADR-013). What it shares with
 * Classic is in MatchRoom; the rules and the map are game-core's world3d.
 *
 * There are guns only. Bullets work as in Classic: never rewound, with a small head start
 * for the shooter's delay (headStart.ts), and one message when they start and when they end.
 */
import { NavMap, createBotMemory3d, decide3d, type BotDifficulty } from "@arena/bot-brain";
import {
  ARENA_3D,
  abandonMatch,
  addPlayer3d,
  advanceGuns3d,
  advancePlayerWithActions3d,
  checkMatchEnd,
  clearBullets3d,
  createState3d,
  createWorld3d,
  idleTick3d,
  nextZoneShrink3d,
  removePlayer3d,
  shoot3d,
  startMatch3d,
  stepWithActions3d,
  updateMatch3d,
  type ActionResult,
  type Bullet3d,
  type BulletEnd3d as EndedBullet,
  type GameState3d,
} from "@pragyan0000/arena-game-core";
import {
  ARENA_3D_ROOM,
  Arena3dState,
  BULLET_END_MESSAGE,
  BULLET_START_MESSAGE,
  DEFAULT_GUN,
  Pickup3dState,
  Player3dState,
  arena3dJoinOptionsSchema,
  fpsModeSchema,
  gunSchema,
  input3dMsgSchema,
  type BulletEnd3d,
  type BulletStart3d,
  type Gun,
  type Input3dMsg,
  type Weapon,
} from "@pragyan0000/arena-protocol";
import type { PlayerIdentity } from "../access/gameToken.js";
import { tickTimes3d } from "../stats/tickTimes.js";
import { MatchRoom, admit, type AppliedInput, type BotMind } from "./MatchRoom.js";
import { headStartTicks } from "./headStart.js";

const world = createWorld3d(ARENA_3D);
let nav: NavMap | undefined;
/** The bots' knowledge of the map. It takes about 0.3 s to work out, so the server asks for it before the first match. */
export function navMap(): NavMap {
  return (nav ??= new NavMap(world));
}

export class Arena3dRoom extends MatchRoom<Arena3dState, GameState3d, Input3dMsg> {
  static override async onAuth(token: string, options: unknown): Promise<PlayerIdentity> {
    return admit(ARENA_3D_ROOM, token, options, arena3dJoinOptionsSchema);
  }

  override state = new Arena3dState();
  protected override sim = createState3d(0);
  protected override readonly mapId = ARENA_3D.id;
  protected override readonly modes = fpsModeSchema;
  protected override readonly weapons = { schema: gunSchema.default(DEFAULT_GUN), forBots: gunSchema.options };
  protected override readonly inputSchema = input3dMsgSchema;

  /** The players at the end of the last tick. */
  #before: GameState3d["players"] = [];
  #started: BulletStart3d[] = [];
  #ended: BulletEnd3d[] = [];

  /** Ticks of a match are timed for GET /stats (NFR-08). */
  protected override tick(): void {
    if (this.lifecycle.phase === "playing") tickTimes3d.measure(() => super.tick());
    else super.tick();
  }

  protected override createSim(seed: number): GameState3d {
    return createState3d(seed);
  }
  protected override addCharacter(id: string, weapon: Weapon): void {
    this.sim = addPlayer3d(world, this.sim, id, weapon as Gun);
  }
  protected override removeCharacter(id: string): void {
    this.sim = removePlayer3d(this.sim, id);
  }
  protected override showPlayer(id: string, shown: { name: string; bot: boolean; weapon: Weapon }): void {
    this.state.players.set(id, Object.assign(new Player3dState(), shown));
  }
  protected override createBotMind(id: string, seed: number, difficulty: BotDifficulty): BotMind {
    let memory = createBotMemory3d(id, seed, difficulty);
    return () => {
      const [input, next] = decide3d(world, navMap(), this.sim, memory);
      memory = next;
      return input;
    };
  }

  protected override passTick(matchIsOver: boolean): void {
    this.#before = this.sim.players;
    this.sim = matchIsOver ? idleTick3d(this.sim) : stepWithActions3d(world, this.sim).state;
  }
  protected override applyInputs(inputs: ReadonlyMap<string, Input3dMsg>): ReadonlyMap<string, ActionResult> {
    this.#before = this.sim.players;
    const { state, actions } = stepWithActions3d(world, this.sim, inputs);
    this.sim = state;
    return actions;
  }
  protected override applyExtraInput(id: string, input: Input3dMsg): ActionResult {
    const { state, actions } = advancePlayerWithActions3d(world, this.sim, id, input);
    this.sim = state;
    return actions.get(id)!;
  }

  /** As in Classic: the bullets in flight first, and then the shots in player id order, each along the aim of the input that fired it. */
  protected override resolveCombat(accepted: ReadonlyArray<AppliedInput<Input3dMsg>>): void {
    const flown = advanceGuns3d(world, this.sim, this.#before);
    this.sim = flown.state;
    this.#noteEnds(flown.ended);
    for (const { id, input } of [...accepted].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const headStart = headStartTicks(this.smoothedRtt(id));
      const { state, fired, ended } = shoot3d(world, this.sim, id, headStart, input);
      this.sim = state;
      this.#started.push(...fired.map((bullet) => startOf(bullet, state.tick, headStart)));
      this.#noteEnds(ended);
    }
  }

  protected override beginMatch(): void {
    this.sim = startMatch3d(world, this.sim);
  }
  protected override updateMatch(): void {
    this.sim = updateMatch3d(world, this.sim);
  }
  protected override matchEnds(): boolean {
    const before = this.sim;
    this.sim = checkMatchEnd(before);
    if (this.sim === before) return false;
    const { state, removed } = clearBullets3d(this.sim);
    this.sim = state;
    for (const { id, x, y, z } of removed) this.#ended.push({ id, tick: state.tick, reason: "match_end", x, y, z, targetId: null });
    return true;
  }
  protected override abandon(): void {
    this.sim = abandonMatch(this.sim);
  }

  protected override bulletsInFlight(): BulletStart3d[] {
    return this.sim.guns.bullets.map((bullet) => startOf(bullet, this.sim.tick, 0));
  }
  #noteEnds(ended: readonly EndedBullet[]): void {
    const { tick } = this.sim;
    for (const { id, reason, x, y, z, targetId } of ended) this.#ended.push({ id, tick, reason, x, y, z, targetId });
  }
  /** At most one message of each kind per tick, the starts first: a bullet can end in the tick it is fired in. */
  protected override sendBullets(): void {
    if (this.#started.length > 0) this.broadcast(BULLET_START_MESSAGE, this.#started);
    if (this.#ended.length > 0) this.broadcast(BULLET_END_MESSAGE, this.#ended);
    this.#started = [];
    this.#ended = [];
  }

  protected override publishPlayers(): void {
    for (const p of this.sim.players) {
      const player = this.state.players.get(p.id);
      if (!player) continue;
      player.x = p.x;
      player.y = p.y;
      player.z = p.z;
      player.vx = p.vx;
      player.vy = p.vy;
      player.vz = p.vz;
      player.yaw = p.yaw;
      player.pitch = p.pitch;
      player.grounded = p.grounded;
      player.hp = p.hp;
      player.alive = p.alive;
      player.fireReadyAt = p.fireReadyAt;
      player.ammo = p.ammo;
      player.reloadUntil = p.reloadUntil;
      player.recoil = p.recoil;
    }
  }

  protected override publishZoneAndPickups(): void {
    const match = this.sim.match!;
    const { zone, pickups } = this.state;
    const shrink = nextZoneShrink3d((match.end?.tick ?? this.sim.tick) - match.startTick);
    zone.x = match.zone.x;
    zone.z = match.zone.z;
    zone.radius = match.zone.radius;
    zone.nextRadius = shrink?.radius ?? 0;
    zone.shrinksAt = shrink ? match.startTick + shrink.elapsed : 0;

    // A pickup never moves or changes, so only new and collected ones matter.
    const current = new Set(match.pickups.map(({ id }) => String(id)));
    for (const id of [...pickups.keys()]) if (!current.has(id)) pickups.delete(id);
    for (const { id, kind, x, y, z } of match.pickups) if (!pickups.has(String(id))) pickups.set(String(id), Object.assign(new Pickup3dState(), { kind, x, y, z }));
  }
}

/** Where a bullet is at `tick`, before its head start, and how it flies on. */
function startOf({ id, shooterId, weapon, x, y, z, vx, vy, vz }: Bullet3d, tick: number, headStart: number): BulletStart3d {
  return { id, shooterId, weapon, x, y, z, vx, vy, vz, tick, headStart };
}
