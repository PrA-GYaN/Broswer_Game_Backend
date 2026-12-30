/**
 * The room that plays Classic (S1-T10 to S1-T13, Sprints 2 to 7). What it shares with the
 * 3D mode is in MatchRoom.
 *
 * game-core judges and applies each input's actions (fire, dash, shield). A shot is tested
 * against where the other players were at the shooter's viewTick, within a limit
 * (rewind.ts, ADR-004). That is the laser. Guns fire bullets, which game-core moves every
 * tick; they are never rewound, but get a small head start (headStart.ts, ADR-012). Clients
 * get a message when a bullet starts and when it ends.
 */
import { createBotMemory, decide, type BotDifficulty } from "@arena/bot-brain";
import {
  ARENA_MAP,
  LASER_DAMAGE,
  WEAPON_IDS,
  abandonMatch,
  addPlayer,
  advanceBullets,
  advancePlayerWithActions,
  castLaser,
  checkMatchEnd,
  clearBullets,
  createState,
  damagePlayer,
  fireGun,
  hitboxOf,
  type Hitbox,
  idleTick,
  nextZoneShrink,
  removePlayer,
  startMatch,
  step,
  stepWithActions,
  updateMatch,
  type ActionResult,
  type Bullet,
  type GameState,
} from "@pragyan0000/arena-game-core";
import {
  ARENA_ROOM,
  ArenaState,
  BULLET_END_MESSAGE,
  BULLET_START_MESSAGE,
  DEFAULT_WEAPON,
  PickupState,
  PlayerState,
  arenaJoinOptionsSchema,
  classicModeSchema,
  inputMsgSchema,
  weaponSchema,
  type BulletEnd,
  type BulletStart,
  type InputMsg,
  type Weapon,
} from "@pragyan0000/arena-protocol";
import type { PlayerIdentity } from "../access/gameToken.js";
import { MatchRoom, admit, type AppliedInput, type BotMind } from "./MatchRoom.js";
import { PositionHistory } from "./PositionHistory.js";
import { headStartTicks } from "./headStart.js";
import { rewindTicks } from "./rewind.js";

export * from "./MatchRoom.js";

export class ArenaMatchRoom extends MatchRoom<ArenaState, GameState, InputMsg> {
  /**
   * Runs during matchmaking, before a room is created or a seat reserved. What it
   * returns becomes `client.auth`. Colyseus calls it without `this`.
   */
  static override async onAuth(token: string, options: unknown): Promise<PlayerIdentity> {
    return admit(ARENA_ROOM, token, options, arenaJoinOptionsSchema);
  }

  override state = new ArenaState();
  protected override sim = createState(0);
  protected override readonly mapId = ARENA_MAP.id;
  protected override readonly modes = classicModeSchema;
  protected override readonly weapons = { schema: weaponSchema.default(DEFAULT_WEAPON), forBots: WEAPON_IDS };
  protected override readonly inputSchema = inputMsgSchema;

  readonly #history = new PositionHistory<readonly Hitbox[]>();
  /** The players at the end of the last tick: where they were when the bullets of this tick set off. */
  #before: GameState["players"] = [];
  /** The bullets that started and ended in this tick, for the clients. */
  #started: BulletStart[] = [];
  #ended: BulletEnd[] = [];

  protected override createSim(seed: number): GameState {
    return createState(seed);
  }
  protected override addCharacter(id: string, weapon: Weapon): void {
    this.sim = addPlayer(this.sim, id, weapon);
  }
  protected override removeCharacter(id: string): void {
    this.sim = removePlayer(this.sim, id);
  }
  protected override showPlayer(id: string, shown: { name: string; bot: boolean; weapon: Weapon }): void {
    this.state.players.set(id, Object.assign(new PlayerState(), shown));
  }
  protected override createBotMind(id: string, seed: number, difficulty: BotDifficulty): BotMind {
    let memory = createBotMemory(id, seed, difficulty);
    return () => {
      const [input, next] = decide(this.sim, memory);
      memory = next;
      return input;
    };
  }

  protected override passTick(matchIsOver: boolean): void {
    this.#before = this.sim.players;
    this.sim = matchIsOver ? idleTick(this.sim) : step(this.sim);
  }
  protected override applyInputs(inputs: ReadonlyMap<string, InputMsg>): ReadonlyMap<string, ActionResult> {
    this.#before = this.sim.players;
    const { state, actions } = stepWithActions(this.sim, inputs);
    this.sim = state;
    return actions;
  }
  protected override applyExtraInput(id: string, input: InputMsg): ActionResult {
    const { state, actions } = advancePlayerWithActions(this.sim, id, input);
    this.sim = state;
    return actions.get(id)!;
  }

  /**
   * Step 5: shots and damage (S3-T08, S3-T09, S7-T04). Movement collisions are part of
   * step 3, as in the client's prediction.
   *
   * The bullets already in flight come first: they fly while the players move, and the
   * shots are fired where everybody has arrived. Oldest first, so the order is fixed.
   *
   * Shots are resolved in player id order, so the result doesn't depend on the
   * order messages arrived in. A player killed by an earlier shot doesn't get
   * theirs. The fire interval allows each player at most one shot per tick.
   */
  protected override resolveCombat(accepted: ReadonlyArray<AppliedInput<InputMsg>>): void {
    this.#apply(advanceBullets(this.sim, this.#before));
    for (const shot of [...accepted].sort((a, b) => (a.id < b.id ? -1 : 1))) this.#resolveShot(shot);
  }

  /** Takes over what game-core did with the bullets. */
  #apply({ state, fired = [], ended }: { state: GameState; fired?: readonly Bullet[]; ended: readonly BulletEnd[] }): void {
    this.sim = state;
    this.#started.push(...fired.map(startOf));
    this.#ended.push(...ended);
  }

  /**
   * A gun's bullets start where the shooter is now, with a head start for their delay.
   *
   * The laser starts where the shooter is now and is tested against where the
   * others were at the shooter's viewTick, within the rewind limit. That only
   * reads recorded copies; the damage goes to the target as they are now.
   */
  #resolveShot({ id: shooterId, input: { aim, viewTick } }: AppliedInput<InputMsg>): void {
    const { tick, players } = this.sim;
    const shooter = players.find((p) => p.id === shooterId);
    if (!shooter?.alive) return;
    if (shooter.weapon !== "laser") return this.#apply(fireGun(this.sim, shooterId, aim, headStartTicks(this.smoothedRtt(shooterId))));
    const rewind = rewindTicks(tick, viewTick, this.smoothedRtt(shooterId), this.settings.interpDelayMs);
    // The current tick is recorded in step 7, so for no rewind the live positions are used.
    const hitboxes = rewind === 0 ? players.map(hitboxOf) : (this.#history.at(tick - rewind) ?? []);
    // Only players who are alive now can be hit, or be in the way.
    const targets = hitboxes.filter(({ id }) => id !== shooterId && players.some((p) => p.id === id && p.alive));
    const hit = castLaser(shooter, aim, targets);
    if (hit) this.sim = damagePlayer(this.sim, hit.id, LASER_DAMAGE, shooterId);
  }

  protected override beginMatch(): void {
    this.sim = startMatch(this.sim);
  }
  protected override updateMatch(): void {
    this.sim = updateMatch(this.sim);
  }
  /** Step 7: save every player's position and hitbox for later shots (S3-T05). */
  protected override recordHistory(): void {
    this.#history.record(this.sim.tick, this.sim.players.map(hitboxOf));
  }
  protected override matchEnds(): boolean {
    const before = this.sim;
    this.sim = checkMatchEnd(before);
    if (this.sim === before) return false;
    this.#apply(clearBullets(this.sim));
    return true;
  }
  protected override abandon(): void {
    this.sim = abandonMatch(this.sim);
  }

  protected override bulletsInFlight(): BulletStart[] {
    return this.sim.guns.bullets.map(startOf);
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
      player.vx = p.vx;
      player.vy = p.vy;
      player.aim = p.aim;
      player.hp = p.hp;
      player.alive = p.alive;
      player.shieldUntil = p.shieldUntil;
      player.fireReadyAt = p.fireReadyAt;
      player.dashReadyAt = p.dashReadyAt;
      player.shieldReadyAt = p.shieldReadyAt;
      player.dashTicksLeft = p.dashTicksLeft;
      player.dashX = p.dashX;
      player.dashY = p.dashY;
      player.ammo = p.ammo;
      player.reloadUntil = p.reloadUntil;
      player.recoil = p.recoil;
    }
  }

  protected override publishZoneAndPickups(): void {
    const { match } = this.sim;
    if (!match) return;
    const { zone, pickups } = this.state;
    const shrink = nextZoneShrink((match.end?.tick ?? this.sim.tick) - match.startTick);
    zone.x = match.zone.x;
    zone.y = match.zone.y;
    zone.radius = match.zone.radius;
    zone.nextRadius = shrink?.radius ?? 0;
    zone.shrinksAt = shrink ? match.startTick + shrink.elapsed : 0;

    // A pickup never moves or changes, so only new and collected ones matter.
    const current = new Set(match.pickups.map(({ id }) => String(id)));
    for (const id of [...pickups.keys()]) if (!current.has(id)) pickups.delete(id);
    for (const { id, kind, x, y } of match.pickups) {
      if (pickups.has(String(id))) continue;
      const pickup = new PickupState();
      pickup.kind = kind;
      pickup.x = x;
      pickup.y = y;
      pickups.set(String(id), pickup);
    }
  }
}

/** What clients are told about a bullet, once. */
function startOf({ id, shooterId, weapon, originX, originY, angle, firedAt, headStart }: Bullet): BulletStart {
  return { id, shooterId, weapon, x: originX, y: originY, angle, tick: firedAt, headStart };
}
