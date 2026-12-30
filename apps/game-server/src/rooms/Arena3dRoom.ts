/**
 * The room that plays the 3D mode, `fps` (S8-T08 to S8-T10, ADR-013). What it shares with
 * Classic is in MatchRoom; the rules and the maps are game-core's world3d.
 *
 * There are guns only, and a shot is over in the tick it is fired (S10-T06, ADR-014). It is
 * judged against where the shooter saw the others and the doors, by the laser's rules
 * (rewind.ts, LAG-07), and goes out in one message per tick.
 */
import { randomInt } from "node:crypto";
import { createBotMemory3d, decide3d, type BotDifficulty } from "@arena/bot-brain";
import {
  abandonMatch,
  addPlayer3d,
  advancePlayerWithActions3d,
  checkMatchEnd,
  MAPS_3D,
  createState3d,
  idleTick3d,
  nextZoneShrink3d,
  removePlayer3d,
  shoot3d,
  startMatch3d,
  stepWithActions3d,
  updateMatch3d,
  type ActionResult,
  type GameState3d,
  type Map3d,
  type Seen3d,
  type Shot3d,
} from "@pragyan0000/arena-game-core";
import {
  ARENA_3D_ROOM,
  Arena3dState,
  DEFAULT_GUN,
  Door3dState,
  Pickup3dState,
  Player3dState,
  SHOTS_MESSAGE,
  arena3dJoinOptionsSchema,
  fpsModeSchema,
  gunSchema,
  input3dMsgSchema,
  type Gun,
  type Input3dMsg,
  type Shot3dMsg,
  type Weapon,
} from "@pragyan0000/arena-protocol";
import type { PlayerIdentity } from "../access/gameToken.js";
import { tickTimes3d } from "../stats/tickTimes.js";
import { MatchRoom, admit, type AppliedInput, type BotMind } from "./MatchRoom.js";
import { PositionHistory } from "./PositionHistory.js";
import { playable } from "./maps3d.js";
import { rewindTicks } from "./rewind.js";

export class Arena3dRoom extends MatchRoom<Arena3dState, GameState3d, Input3dMsg> {
  static override async onAuth(token: string, options: unknown): Promise<PlayerIdentity> {
    return admit(ARENA_3D_ROOM, token, options, arena3dJoinOptionsSchema);
  }

  override state = new Arena3dState();
  protected override sim = createState3d(0);
  /** What it plays on. Drawn in onCreate, before anything uses it. */
  #ground = playable(MAPS_3D[0]!);
  protected override get mapId(): string {
    return this.#ground.world.map.id;
  }
  protected override readonly modes = fpsModeSchema;
  protected override readonly weapons = { schema: gunSchema.default(DEFAULT_GUN), forBots: gunSchema.options };
  protected override readonly inputSchema = input3dMsgSchema;

  readonly #history = new PositionHistory<Seen3d>();
  /** The shots of this tick, for the clients. */
  #shots: Shot3dMsg[] = [];

  override onCreate(options: unknown): void | Promise<void> {
    this.#ground = playable(this.pickMap(options));
    for (const { id } of this.#ground.world.map.doors) this.state.doors.set(id, new Door3dState());
    return super.onCreate(options);
  }
  /** Any map, each as likely as the others (S10-T04). What a client sends doesn't count here. */
  protected pickMap(_options: unknown): Map3d {
    return MAPS_3D[randomInt(MAPS_3D.length)]!;
  }

  /** Ticks of a match are timed for GET /stats (NFR-08). */
  protected override tick(): void {
    if (this.lifecycle.phase === "playing") tickTimes3d.measure(() => super.tick());
    else super.tick();
  }

  protected override createSim(seed: number): GameState3d {
    return createState3d(seed);
  }
  protected override addCharacter(id: string, weapon: Weapon): void {
    this.sim = addPlayer3d(this.#ground.world, this.sim, id, weapon as Gun);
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
      const [input, next] = decide3d(this.#ground.world, this.#ground.nav, this.sim, memory);
      memory = next;
      return input;
    };
  }

  protected override passTick(matchIsOver: boolean): void {
    this.sim = matchIsOver ? idleTick3d(this.sim) : stepWithActions3d(this.#ground.world, this.sim).state;
  }
  protected override applyInputs(inputs: ReadonlyMap<string, Input3dMsg>): ReadonlyMap<string, ActionResult> {
    const { state, actions } = stepWithActions3d(this.#ground.world, this.sim, inputs);
    this.sim = state;
    return actions;
  }
  protected override applyExtraInput(id: string, input: Input3dMsg): ActionResult {
    const { state, actions } = advancePlayerWithActions3d(this.#ground.world, this.sim, id, input);
    this.sim = state;
    return actions.get(id)!;
  }

  /**
   * In player id order, each along the aim of the input that fired it. Somebody killed by an
   * earlier shot doesn't get theirs. The rewind only reads records: the damage goes to the
   * players as they are now.
   */
  protected override resolveCombat(accepted: ReadonlyArray<AppliedInput<Input3dMsg>>): void {
    for (const { id, input } of [...accepted].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const { tick } = this.sim;
      const rewind = rewindTicks(tick, input.viewTick, this.smoothedRtt(id), this.settings.interpDelayMs);
      // The current tick is recorded in step 7, so for no rewind the live positions are used.
      const { state, shot } = shoot3d(this.#ground.world, this.sim, id, input, rewind === 0 ? this.sim : this.#history.at(tick - rewind));
      this.sim = state;
      if (shot) this.#shots.push(messageOf(shot, tick));
    }
  }
  protected override recordHistory(): void {
    const { tick, players, doors } = this.sim;
    this.#history.record(tick, { players, doors });
  }

  protected override beginMatch(): void {
    this.sim = startMatch3d(this.#ground.world, this.sim);
  }
  protected override updateMatch(): void {
    this.sim = updateMatch3d(this.#ground.world, this.sim);
  }
  protected override matchEnds(): boolean {
    const before = this.sim;
    this.sim = checkMatchEnd(before);
    return this.sim !== before;
  }
  protected override abandon(): void {
    this.sim = abandonMatch(this.sim);
  }

  /** Nothing is ever in flight here. */
  protected override bulletsInFlight(): readonly [] {
    return [];
  }
  protected override sendBullets(): void {
    if (this.#shots.length > 0) this.broadcast(SHOTS_MESSAGE, this.#shots);
    this.#shots = [];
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
      player.unrest = p.unrest;
      player.scopedSince = p.scopedSince;
    }
    this.sim.doors.forEach(({ open, changedAt }, i) => {
      const door = this.state.doors.get(this.#ground.world.map.doors[i]!.id)!;
      door.open = open;
      door.changedAt = changedAt;
    });
  }

  protected override publishZoneAndPickups(): void {
    const match = this.sim.match!;
    const { zone, pickups } = this.state;
    const shrink = nextZoneShrink3d(this.#ground.world.map, (match.end?.tick ?? this.sim.tick) - match.startTick);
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

function messageOf({ id, shooterId, weapon, from, ends }: Shot3d, tick: number): Shot3dMsg {
  return { id, tick, shooterId, weapon, from, ends: ends.map(({ x, y, z, hit, targetId, part, through }) => ({ x, y, z, hit, targetId, part, through })) };
}
