/**
 * The authoritative arena room (S1-T10 to S1-T13, Sprints 2 to 4, SRS §7.1, §7.2, §7.6, §8.1, §8.3).
 *
 * - The room owns the simulation: a game-core GameState, advanced by
 *   game-core's `step` exactly once per fixed 33.3 ms tick (30 Hz).
 * - Each input a player sends moves them by one tick and costs one credit.
 *   Credits arrive at 1 per tick, so no client can beat the maximum speed on
 *   average, but one that stalled briefly can catch up (ADR-005).
 * - game-core judges and applies each input's actions (fire, dash, shield). A
 *   shot is tested against where the other players were at the shooter's
 *   viewTick, within a limit (rewind.ts, ADR-004).
 * - Colyseus sends the ArenaState schema to clients at 20 Hz. `serverTick`
 *   changes every tick, so every patch carries it.
 * - Clients only send InputMsg and PongMsg, validated by strict protocol
 *   schemas. No message can set a position, HP or a cooldown: they are copied
 *   from the simulation. Limits and kicks are in ArenaRoom.
 * - A player who loses their connection keeps their slot for 20 s.
 * - The room lives for one match: it waits for players, counts down, locks,
 *   plays, shows the results and disposes itself (MatchLifecycle). The rules of
 *   the match (zone, pickups, scores, end) are in game-core (ADR-011).
 * - Rooms are grouped by `mode` (filterBy, see app.ts) and refuse a client
 *   with another PROTOCOL_VERSION before any room is created or joined.
 */
import { randomInt } from "node:crypto";
import { DEFAULT_INTERP_DELAY_MS } from "@arena/config/env";
import { ClientState, CloseCode, ServerError, validate, type Client } from "@colyseus/core";
import {
  ACTION_FIRE,
  ARENA_MAP,
  LASER_DAMAGE,
  TICK_RATE,
  addPlayer,
  advancePlayerWithActions,
  castLaser,
  checkMatchEnd,
  createState,
  damagePlayer,
  hitboxOf,
  idleTick,
  nextZoneShrink,
  removePlayer,
  standings,
  startMatch,
  step,
  stepWithActions,
  updateMatch,
  type ActionResult,
  type GameState,
} from "@pragyan0000/arena-game-core";
import {
  ArenaState,
  INPUT_MESSAGE,
  MATCH_STARTED_CODE,
  PING_MESSAGE,
  PONG_MESSAGE,
  PROTOCOL_MISMATCH_CODE,
  PROTOCOL_VERSION,
  PickupState,
  PlayerState,
  RECONNECTION_WINDOW_S,
  ScoreState,
  arenaJoinOptionsSchema,
  gameModeSchema,
  inputMsgSchema,
  pongMsgSchema,
  protocolMismatchMessage,
  type ArenaJoinOptions,
  type InputMsg,
  type MatchPhase,
  type PingMsg,
} from "@pragyan0000/arena-protocol";
import { rootLogger } from "../logger.js";
import { countRejection } from "../rejections.js";
import { ArenaRoom, type KickReason } from "./ArenaRoom.js";
import { InputCredits } from "./InputCredits.js";
import { InputQueue } from "./InputQueue.js";
import { MatchLifecycle } from "./MatchLifecycle.js";
import { OverflowTimer } from "./OverflowTimer.js";
import { PositionHistory } from "./PositionHistory.js";
import { RttTracker } from "./RttTracker.js";
import { newMatchId } from "./matchId.js";
import { rewindTicks } from "./rewind.js";

/** At most 8 humans per room (SRS §8.3). */
export const MAX_PLAYERS = 8;
/** State patches per second (SRS §7.1). */
export const PATCH_RATE_HZ = 20;
export const PATCH_MS = 1000 / PATCH_RATE_HZ;
/** Inputs a player may have waiting (SRS §7.2); more are dropped and counted. */
export const INPUT_QUEUE_LIMIT = 10;
/** Input credits a player can save up: 200 ms of catching up (SRS §7.2). */
export const MAX_BANKED_CREDITS = 6;
/** Inputs applied for one player in one tick, at most (SRS §7.2). */
export const MAX_INPUTS_PER_TICK = 2;
/** A queue that overflows continuously for longer than this gets its player kicked: 2 s. */
export const OVERFLOW_KICK_TICKS = 2 * TICK_RATE;
/** An overflow ends after this long without a dropped input: 200 ms. */
export const OVERFLOW_GAP_TICKS = TICK_RATE / 5;
export const PING_INTERVAL_MS = 1000;
/** HTTP status for join options that are not valid. */
export const INVALID_JOIN_OPTIONS_CODE = 400;

/**
 * Checks a client's join options. The version is checked first, so a client
 * from an older release always gets the refresh instruction, whatever else
 * its options contain.
 */
export function checkJoinOptions(options: unknown): ArenaJoinOptions {
  const version = typeof options === "object" && options !== null ? (options as { protocolVersion?: unknown }).protocolVersion : undefined;
  if (version !== PROTOCOL_VERSION) {
    throw new ServerError(PROTOCOL_MISMATCH_CODE, protocolMismatchMessage(version));
  }
  const parsed = arenaJoinOptionsSchema.safeParse(options);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(options)"}: ${issue.message}`);
    throw new ServerError(INVALID_JOIN_OPTIONS_CODE, `Invalid join options: ${problems.join("; ")}`);
  }
  return parsed.data;
}

/** Settings of this server that every arena room gets from defineRooms. */
export interface ArenaRoomSettings {
  readonly interpDelayMs: number;
  readonly region: string;
  /** The release (git SHA) that is running. Null when it isn't known, as in local development. */
  readonly serverVersion: string | null;
}
export const DEFAULT_ROOM_SETTINGS: ArenaRoomSettings = { interpDelayMs: DEFAULT_INTERP_DELAY_MS, region: "local", serverVersion: null };

/** What identifies a match, fixed when it starts. In memory only until results are stored (S6). */
export interface MatchRecord {
  /** UUIDv7. */
  readonly id: string;
  /** The seed the room's simulation was created with. */
  readonly seed: number;
  readonly map: string;
  readonly mode: string;
  readonly region: string;
  readonly serverVersion: string | null;
}

/** What the server keeps about one player besides their character. */
interface PlayerSession {
  /** The current connection, or the last one while disconnected. */
  client: Client;
  /** False while the slot is held for a player who lost their connection. */
  connected: boolean;
  readonly queue: InputQueue;
  readonly credits: InputCredits;
  readonly overflow: OverflowTimer;
  droppedThisTick: boolean;
  readonly rtt: RttTracker;
}

/** An input applied in the current tick, and what became of its actions. */
interface AppliedInput {
  readonly id: string;
  readonly input: InputMsg;
  readonly result: ActionResult;
}

/** An accepted FIRE action, waiting for step 5. */
interface Shot {
  readonly shooterId: string;
  readonly aim: number;
  readonly viewTick: number;
}

export class ArenaMatchRoom extends ArenaRoom<{ state: ArenaState }> {
  /**
   * Runs during matchmaking, before a room is created or a seat reserved
   * (S1-T10): a client with another PROTOCOL_VERSION never gets in.
   */
  static override async onAuth(_token: string, options: unknown): Promise<true> {
    try {
      checkJoinOptions(options);
    } catch (error) {
      const { code, message } = error as ServerError;
      rootLogger().info({ roomName: "arena", code, reason: message }, "arena join refused");
      throw error;
    }
    return true;
  }

  override maxClients = MAX_PLAYERS;
  override patchRate = PATCH_MS;
  override state = new ArenaState();

  /** Protected for tests, which use other durations or skip phases. Nothing a client sends reaches it. */
  protected readonly lifecycle = new MatchLifecycle();

  #seed = 0;
  #sim: GameState = createState(0);
  #match: MatchRecord | undefined;
  readonly #sessions = new Map<string, PlayerSession>();
  readonly #history = new PositionHistory();
  #settings = DEFAULT_ROOM_SETTINGS;
  /** Passed from step 3 to step 4, and from step 4 to step 5, of the same tick. */
  #applied: AppliedInput[] = [];
  #shots: Shot[] = [];

  override messages = {
    [INPUT_MESSAGE]: validate(inputMsgSchema, (client: Client, input) => this.#receive(client, input)),
    [PONG_MESSAGE]: validate(pongMsgSchema, (client: Client, { id }) => {
      this.#sessions.get(client.sessionId)?.rtt.pong(id, performance.now());
    }),
  };

  override onCreate(options: unknown): void {
    // Rooms created by the server itself (tests, later bots) skip onAuth, so the mode is checked here too.
    const mode = gameModeSchema.safeParse((options as { mode?: unknown } | undefined)?.mode);
    if (!mode.success) throw new ServerError(INVALID_JOIN_OPTIONS_CODE, "Invalid join options: mode");

    // From defineRooms, never from a client: checkJoinOptions refuses unknown options.
    const { interpDelayMs, region, serverVersion } = { ...DEFAULT_ROOM_SETTINGS, ...(options as Partial<ArenaRoomSettings>) };
    this.#settings = { interpDelayMs, region, serverVersion };

    const seed = randomInt(0, 2 ** 32) | 0;
    this.#seed = seed;
    this.#sim = createState(seed);
    this.state.mode = mode.data;
    this.state.mapId = ARENA_MAP.id;
    // setFixedTimestep runs a whole number of fixed steps per timer firing,
    // using an accumulator: after a pause (GC, a slow tick) it runs the missed
    // steps at once, so the room stays at 30 ticks per second (R85-04).
    // 1000 / TICK_RATE is game-core's TICK_MS.
    this.setFixedTimestep(() => this.tick(), TICK_RATE);
    this.clock.setInterval(() => this.#pingPlayers(), PING_INTERVAL_MS);
    this.log.info({ mode: mode.data, seed, tickRateHz: TICK_RATE, patchRateHz: PATCH_RATE_HZ, maxPlayers: MAX_PLAYERS }, "arena room created");
  }

  /** Whether the match has yet to start, so that new players may come in. */
  protected get acceptsPlayers(): boolean {
    return this.lifecycle.phase === "waiting" || this.lifecycle.phase === "filling" || this.lifecycle.phase === "countdown";
  }

  /**
   * Colyseus asks this before it reserves a seat. `lock()` only hides the room from
   * matchmaking, so a request that found the room just before is refused here, and
   * joinOrCreate then finds another room. Held slots don't pass through here.
   */
  override hasReachedMaxClients(): boolean {
    return !this.acceptsPlayers || super.hasReachedMaxClients();
  }

  override onJoin(client: Client): void {
    // A seat reserved before the match started, and used too late (R30-06-00).
    if (!this.acceptsPlayers) throw new ServerError(MATCH_STARTED_CODE, "This match has already started. Please join again.");
    this.guard(client);
    this.#sim = addPlayer(this.#sim, client.sessionId);
    this.#sessions.set(client.sessionId, {
      client,
      connected: true,
      queue: new InputQueue(INPUT_QUEUE_LIMIT),
      credits: new InputCredits(MAX_BANKED_CREDITS),
      overflow: new OverflowTimer(OVERFLOW_KICK_TICKS, OVERFLOW_GAP_TICKS),
      droppedThisTick: false,
      rtt: new RttTracker(),
    });
    this.lifecycle.playerJoined(this.#sim.tick);
    this.state.players.set(client.sessionId, new PlayerState());
    this.#publish();
    this.#playerLog(client).info({ players: this.#sessions.size }, "player joined");
  }

  /**
   * The connection was lost without the client asking to leave: hold the slot
   * for RECONNECTION_WINDOW_S (S2-T09, SRS §8.3). The character stays in the
   * arena and stands still, and can be hurt and eliminated. Colyseus counts the held seat towards maxClients,
   * keeps the room alive, and calls onLeave if the time runs out.
   */
  override onDrop(client: Client, code?: number): void {
    const session = this.#sessions.get(client.sessionId);
    if (!session) return; // kicked: no slot is held
    session.connected = false;
    session.queue.discard();
    this.#playerLog(client).info({ code, holdS: RECONNECTION_WINDOW_S }, "player disconnected");
    // Rejects when the time runs out, or at once if the room is closing. onLeave handles both.
    this.allowReconnection(client, RECONNECTION_WINDOW_S).catch(() => undefined);
  }

  /** The player is back: same slot, character, position and lastProcessedSeq, on a fresh connection. */
  override onReconnect(client: Client): void {
    const session = this.#sessions.get(client.sessionId);
    if (!session) throw new ServerError(CloseCode.FAILED_TO_RECONNECT, "This player is no longer in the room.");
    this.guard(client);
    session.client = client;
    session.connected = true;
    session.credits.reset();
    session.overflow.reset();
    session.droppedThisTick = false;
    session.rtt.reset();
    this.#playerLog(client).info({ players: this.#sessions.size }, "player reconnected");
  }

  /**
   * A deliberate leave, or the end of a held slot. A kicked player is already gone by now.
   * During a match, leaving for any reason counts as being eliminated.
   */
  override onLeave(client: Client, code?: number): void {
    this.#removePlayer(client, { code });
  }

  protected override onKick(client: Client, reason: KickReason): void {
    this.#removePlayer(client, { kicked: reason });
  }

  #removePlayer(client: Client, details: { code?: number | undefined; kicked?: KickReason }): void {
    const session = this.#sessions.get(client.sessionId);
    if (!session) return;
    this.#sessions.delete(client.sessionId);
    this.#sim = removePlayer(this.#sim, client.sessionId);
    this.state.players.delete(client.sessionId);
    this.#playerLog(client).info({ ...details, players: this.#sessions.size, droppedInputs: session.queue.dropped }, "player left");
  }

  /** A player's smoothed RTT in ms. Undefined until they answer a ping, so callers need a fallback. */
  smoothedRtt(sessionId: string): number | undefined {
    return this.#sessions.get(sessionId)?.rtt.smoothedMs;
  }

  /** The match being played or just finished. Undefined until it starts, and then the same until the room is gone. */
  get matchRecord(): MatchRecord | undefined {
    return this.#match;
  }

  /** `phase` is `disposed` after a full match, and otherwise the phase in which everyone left or the server stopped. */
  override onDispose(): void {
    this.log.info({ serverTick: this.#sim.tick, phase: this.lifecycle.phase }, "arena room disposed");
  }

  /**
   * One fixed simulation tick, in the order of SRS §7.2. The empty steps are
   * filled in by later sprints. Protected so tests can observe or break it.
   */
  protected tick(): void {
    if (this.lifecycle.phase === "disposed") return; // closing, while the last clients are disconnected
    this.#earnCredits(); // 1
    this.#queueBotInputs(); // 2
    this.#processInputs(); // 3
    this.#checkGameRules(); // 4
    this.#resolveCombat(); // 5
    this.#updateWorld(); // 6
    this.#recordHistory(); // 7
    this.#checkMatchEnd(); // 8

    this.#publish();
    this.#kickOverflowing();
  }

  /** Step 1: each player earns 1 input credit (S2-T01). */
  #earnCredits(): void {
    for (const session of this.#sessions.values()) if (session.connected) session.credits.earn();
  }

  /** Step 2 (S5): bots add their inputs to their queues, and then follow the same path as humans. */
  #queueBotInputs(): void {}

  /**
   * Step 3: apply each player's queued inputs in seq order, 1 credit each and
   * at most MAX_INPUTS_PER_TICK (S2-T02). Everyone's first input is applied
   * together by `step`; the second inputs follow one by one in player id
   * order, so the result depends only on the inputs. A player with no input
   * stands still.
   *
   * Outside `playing` nobody moves or acts: inputs are acknowledged and dropped,
   * so none is left over for the start of the match. Before the match the
   * simulation still separates players who spawned on top of each other; after it
   * everything stays as it was at the end (R30-19-00).
   */
  #processInputs(): void {
    this.#applied = [];
    if (this.lifecycle.phase !== "playing") {
      this.#discardInputs();
      this.#sim = this.lifecycle.phase === "ended" ? idleTick(this.#sim) : step(this.#sim);
      return;
    }
    const first = new Map<string, InputMsg>();
    const extra: Array<[id: string, input: InputMsg]> = [];
    for (const { id } of this.#sim.players) {
      const session = this.#sessions.get(id);
      if (!session?.connected) continue;
      const { queue, credits } = session;
      for (let n = 0; n < MAX_INPUTS_PER_TICK && queue.size > 0 && credits.spend(); n++) {
        const input = queue.next()!;
        if (n === 0) first.set(id, input);
        else extra.push([id, input]);
        this.state.players.get(id)!.lastProcessedSeq = input.seq;
      }
      if (queue.size > 0 && credits.banked === 0) countRejection("budget");
      credits.settle();
    }
    const { state, actions } = stepWithActions(this.#sim, first);
    this.#sim = state;
    for (const [id, input] of first) this.#applied.push({ id, input, result: actions.get(id)! });
    for (const [id, input] of extra) {
      const next = advancePlayerWithActions(this.#sim, id, input);
      this.#sim = next.state;
      this.#applied.push({ id, input, result: next.actions.get(id)! });
    }
  }

  #discardInputs(): void {
    for (const [id, { queue, credits }] of this.#sessions) {
      const player = this.state.players.get(id)!;
      for (let input = queue.next(); input; input = queue.next()) player.lastProcessedSeq = input.seq;
      credits.settle();
    }
  }

  /**
   * Step 4: the outcome of the game rules (S3-T04): alive, cooldowns and fire
   * rate. game-core has already checked them in step 3, action by action as it
   * applied each input, because a dash changes that very input's movement. Here
   * the refused actions are counted and the accepted shots lined up for step 5.
   */
  #checkGameRules(): void {
    this.#shots = [];
    for (const { id, input, result } of this.#applied) {
      countRejection("cooldown", countBits(result.onCooldown));
      countRejection("dead", countBits(result.whileDead));
      if (result.accepted & ACTION_FIRE) this.#shots.push({ shooterId: id, aim: input.aim, viewTick: input.viewTick });
    }
  }

  /**
   * Step 5: shots and damage (S3-T08, S3-T09). Movement collisions are part of
   * step 3, as in the client's prediction.
   *
   * Shots are resolved in player id order, so the result doesn't depend on the
   * order messages arrived in. A player killed by an earlier shot doesn't get
   * theirs. The fire interval allows each player at most one shot per tick.
   */
  #resolveCombat(): void {
    this.#shots.sort((a, b) => (a.shooterId < b.shooterId ? -1 : 1));
    for (const shot of this.#shots) this.#resolveShot(shot);
  }

  /**
   * The laser starts where the shooter is now and is tested against where the
   * others were at the shooter's viewTick, within the rewind limit. That only
   * reads recorded copies; the damage goes to the target as they are now.
   */
  #resolveShot({ shooterId, aim, viewTick }: Shot): void {
    const { tick, players } = this.#sim;
    const shooter = players.find((p) => p.id === shooterId);
    if (!shooter?.alive) return;
    const rewind = rewindTicks(tick, viewTick, this.smoothedRtt(shooterId), this.#settings.interpDelayMs);
    // The current tick is recorded in step 7, so for no rewind the live positions are used.
    const hitboxes = rewind === 0 ? players.map(hitboxOf) : this.#history.at(tick - rewind);
    // Only players who are alive now can be hit, or be in the way.
    const targets = hitboxes.filter(({ id }) => id !== shooterId && players.some((p) => p.id === id && p.alive));
    const hit = castLaser(shooter, aim, targets);
    if (hit) this.#sim = damagePlayer(this.#sim, hit.id, LASER_DAMAGE, shooterId);
  }

  /** Step 6: zone, pickups (both only during a match) and the phase timers, once per tick. */
  #updateWorld(): void {
    this.#sim = updateMatch(this.#sim);
    for (let next = this.#nextPhase(); next; next = this.#nextPhase()) this.#enter(next);
  }

  #nextPhase(): MatchPhase | undefined {
    const connected = [...this.#sessions.values()].filter((s) => s.connected).length;
    return this.lifecycle.next(this.#sim.tick, { slots: this.#sessions.size, connected, capacity: this.maxClients });
  }

  #enter(phase: MatchPhase): void {
    const from = this.lifecycle.phase;
    this.lifecycle.enter(phase, this.#sim.tick);
    if (phase === "playing") this.#startMatch();
    this.log.info({ from, to: phase, serverTick: this.#sim.tick, players: this.#sessions.size }, "phase changed");
    // Everyone still here gets a normal close, and their slots are not held. Colyseus then disposes the room.
    if (phase === "disposed") void this.disconnect();
  }

  /** The countdown is over: closes the room to new players and starts the match with those who are in it. */
  #startMatch(): void {
    // An explicit lock: unlike the automatic one of a full room, it stays when a player leaves.
    this.lock().catch((error: Error) => this.report(error, "lock"));
    const { region, serverVersion } = this.#settings;
    this.#match = { id: newMatchId(), seed: this.#seed, map: ARENA_MAP.id, mode: this.state.mode, region, serverVersion };
    this.setMatchId(this.#match.id);
    this.#sim = startMatch(this.#sim);
    const { id: _id, ...details } = this.#match;
    this.log.info({ ...details, players: this.#sim.players.length }, "match started");
  }

  /** Step 7: save every player's position and hitbox for later shots (S3-T05). */
  #recordHistory(): void {
    this.#history.record(this.#sim.tick, this.#sim.players.map(hitboxOf));
  }

  /** Step 8: end the match when time is up or at most one player is left. Everything in this tick still counts. */
  #checkMatchEnd(): void {
    const before = this.#sim;
    this.#sim = checkMatchEnd(before);
    const { match } = this.#sim;
    if (this.#sim === before || !match?.end) return;
    this.log.info({ reason: match.end.reason, playedTicks: match.end.tick - match.startTick, standings: standings(this.#sim) }, "match ended");
    this.#enter("ended");
  }

  /** Kicks players whose queue has kept overflowing for more than 2 s (S2-T03). */
  #kickOverflowing(): void {
    for (const session of this.#sessions.values()) {
      const tooLong = session.overflow.update(session.droppedThisTick);
      session.droppedThisTick = false;
      if (tooLong) this.kick(session.client, "queue_overflow");
    }
  }

  #receive(client: Client, input: InputMsg): void {
    const session = this.#sessions.get(client.sessionId);
    if (!session) return;
    if (session.queue.push(input) !== "full") return;
    countRejection("queue_full");
    session.droppedThisTick = true;
    // Warn once per player; the totals are logged when the player leaves.
    if (session.queue.dropped.full === 1) {
      this.#playerLog(client).warn({ limit: session.queue.limit }, "input queue full: dropping inputs");
    }
  }

  /** Sends every connected player a ping (S2-T06). */
  #pingPlayers(): void {
    for (const { client, connected, rtt } of this.#sessions.values()) {
      // Before the join handshake is done Colyseus holds messages back, which would count as latency.
      if (!connected || client.state !== ClientState.JOINED) continue;
      const ping: PingMsg = { id: rtt.ping(performance.now()) };
      client.send(PING_MESSAGE, ping);
    }
  }

  /** Copies the simulation into the synchronised state: the only place its values are written. */
  #publish(): void {
    this.state.serverTick = this.#sim.tick;
    for (const p of this.#sim.players) {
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
    }
    this.state.phase = this.lifecycle.phase;
    this.state.phaseEndsAt = this.lifecycle.endsAt;
    this.state.matchId = this.#match?.id ?? "";
    this.#publishMatch();
  }

  #publishMatch(): void {
    const { match } = this.#sim;
    if (!match) return;
    const { zone, pickups, scores } = this.state;
    const shrink = nextZoneShrink((match.end?.tick ?? this.#sim.tick) - match.startTick);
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

    for (const standing of standings(this.#sim)) {
      let score = scores.get(standing.id);
      if (!score) scores.set(standing.id, (score = new ScoreState()));
      score.eliminations = standing.eliminations;
      score.score = standing.score;
      score.placement = standing.placement;
    }
  }

  #playerLog(client: Client) {
    return this.log.child({ sessionId: client.sessionId, userId: null });
  }
}

function countBits(mask: number): number {
  let count = 0;
  for (let rest = mask; rest !== 0; rest &= rest - 1) count++;
  return count;
}
