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
 *   viewTick, within a limit (rewind.ts, ADR-004). That is the laser. Guns fire bullets,
 *   which game-core moves every tick; they are never rewound, but get a small head start
 *   (headStart.ts, ADR-012). Clients get a message when a bullet starts and when it ends.
 * - Every player picks a weapon when they join and keeps it until they leave the room.
 * - Colyseus sends the ArenaState schema to clients at 20 Hz. `serverTick`
 *   changes every tick, so every patch carries it.
 * - Clients only send InputMsg and PongMsg, validated by strict protocol
 *   schemas. No message can set a position, HP or a cooldown: they are copied
 *   from the simulation. Limits and kicks are in ArenaRoom.
 * - A player who loses their connection keeps their slot for 20 s.
 * - The room lives for one match: it waits for players, counts down, locks,
 *   plays, shows the results and disposes itself (MatchLifecycle). The rules of
 *   the match (zone, pickups, scores, end) are in game-core (ADR-011).
 * - Rooms are grouped by `mode` (filterBy, see app.ts). Before any room is created
 *   or joined, onAuth refuses a client with another PROTOCOL_VERSION, without a
 *   valid game token, or with a ban (access/access.ts).
 * - Bots fill the room up to 6 participants when the countdown starts, and make
 *   room for humans who join until it ends (S5, ADR-009). A bot is an entry in
 *   #bots with no Colyseus client: nothing about connections applies to it. Its
 *   inputs take the same way as a human's: #intake, queue, credits, rules.
 * - When the match is over, or every human has left it, its result goes to the
 *   recorder (results/sink.ts), which outlives the room.
 */
import { randomInt } from "node:crypto";
import { DEFAULT_INTERP_DELAY_MS } from "@arena/config/env";
import { BOT_DIFFICULTIES, BOT_NAMES, DEFAULT_BOT_DIFFICULTY, createBotMemory, decide, type BotDifficultyName, type BotMemory } from "@arena/bot-brain";
import type { MatchResult } from "@arena/db";
import { ClientState, CloseCode, ServerError, validate, type Client, type Deferred } from "@colyseus/core";
import {
  ACTION_FIRE,
  ARENA_MAP,
  LASER_DAMAGE,
  TICK_RATE,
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
  idleTick,
  nextZoneShrink,
  removePlayer,
  standings,
  startMatch,
  step,
  stepWithActions,
  updateMatch,
  type ActionResult,
  type Bullet,
  type GameState,
  type MatchEndReason,
} from "@pragyan0000/arena-game-core";
import {
  ALREADY_IN_ROOM_CODE,
  ArenaState,
  BULLET_END_MESSAGE,
  BULLET_START_MESSAGE,
  DEFAULT_WEAPON,
  GAME_TOKEN_REJECTED_CODE,
  INPUT_MESSAGE,
  MATCH_STARTED_CODE,
  MATCH_SUMMARY_MESSAGE,
  PING_MESSAGE,
  PONG_MESSAGE,
  PROTOCOL_MISMATCH_CODE,
  PROTOCOL_VERSION,
  PickupState,
  PlayerState,
  RECONNECTION_WINDOW_S,
  ScoreState,
  arenaJoinOptionsSchema,
  botDisplayName,
  classicModeSchema,
  inputMsgSchema,
  pongMsgSchema,
  protocolMismatchMessage,
  weaponSchema,
  type ArenaJoinOptions,
  type BulletEnd,
  type BulletStart,
  type InputMsg,
  type MatchPhase,
  type MatchSummary,
  type ParticipantSummary,
  type PingMsg,
  type Weapon,
} from "@pragyan0000/arena-protocol";
import type { z } from "zod";
import { authorisePlayer } from "../access/access.js";
import type { PlayerIdentity } from "../access/gameToken.js";
import type { JoinStatus } from "../access/api.js";
import { isBlocked, liveRooms } from "../admin/kickChannel.js";
import { rootLogger } from "../logger.js";
import { countRejection } from "../rejections.js";
import { submitResult } from "../results/sink.js";
import { countedRooms } from "../stats/liveStats.js";
import { ArenaRoom, type KickReason } from "./ArenaRoom.js";
import { InputCredits } from "./InputCredits.js";
import { InputQueue } from "./InputQueue.js";
import { MatchLifecycle } from "./MatchLifecycle.js";
import { OverflowTimer } from "./OverflowTimer.js";
import { PositionHistory } from "./PositionHistory.js";
import { RttTracker } from "./RttTracker.js";
import { headStartTicks } from "./headStart.js";
import { newMatchId } from "./matchId.js";
import { rewindTicks } from "./rewind.js";

/** At most 8 humans per room (SRS §8.3). */
export const MAX_PLAYERS = 8;
/** Bots fill a room up to this many participants (SRS §8.2). With 6 to 8 humans there are none. */
export const BOT_FILL_TARGET = 6;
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
export function checkJoinOptions<T = ArenaJoinOptions>(options: unknown, schema: z.ZodType<T> = arenaJoinOptionsSchema as unknown as z.ZodType<T>): T {
  const version = typeof options === "object" && options !== null ? (options as { protocolVersion?: unknown }).protocolVersion : undefined;
  if (version !== PROTOCOL_VERSION) {
    throw new ServerError(PROTOCOL_MISMATCH_CODE, protocolMismatchMessage(version));
  }
  const parsed = schema.safeParse(options);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(options)"}: ${issue.message}`);
    throw new ServerError(INVALID_JOIN_OPTIONS_CODE, `Invalid join options: ${problems.join("; ")}`);
  }
  return parsed.data;
}

/** Everything a client has to pass before Colyseus finds or creates a room for it. */
export async function admit(roomName: string, token: unknown, options: unknown, schema?: z.ZodType): Promise<PlayerIdentity> {
  try {
    checkJoinOptions(options, schema);
    return await authorisePlayer(token);
  } catch (error) {
    if (error instanceof ServerError) rootLogger().info({ roomName, code: error.code, reason: error.message }, "arena join refused");
    throw error;
  }
}

/** Settings of this server that every arena room gets from defineRooms. */
export interface ArenaRoomSettings {
  readonly interpDelayMs: number;
  readonly region: string;
  /** The release (git SHA) that is running. Null when it isn't known, as in local development. */
  readonly serverVersion: string | null;
  readonly botDifficulty: BotDifficultyName;
}
export const DEFAULT_ROOM_SETTINGS: ArenaRoomSettings = {
  interpDelayMs: DEFAULT_INTERP_DELAY_MS,
  region: "local",
  serverVersion: null,
  botDifficulty: DEFAULT_BOT_DIFFICULTY,
};

/** What identifies a match, fixed when it starts. Recorded with its result. */
export interface MatchRecord {
  /** UUIDv7. */
  readonly id: string;
  /** The seed the room's simulation was created with. */
  readonly seed: number;
  readonly map: string;
  readonly mode: string;
  readonly region: string;
  readonly serverVersion: string | null;
  readonly startedAt: Date;
}

/** What the server keeps about every participant, human or bot, besides their character. */
interface Participant {
  readonly name: string;
  readonly queue: InputQueue;
  readonly credits: InputCredits;
  readonly overflow: OverflowTimer;
  droppedThisTick: boolean;
}
function newParticipant(name: string): Participant {
  return {
    name,
    queue: new InputQueue(INPUT_QUEUE_LIMIT),
    credits: new InputCredits(MAX_BANKED_CREDITS),
    overflow: new OverflowTimer(OVERFLOW_KICK_TICKS, OVERFLOW_GAP_TICKS),
    droppedThisTick: false,
  };
}

interface Bot extends Participant {
  memory: BotMemory;
}

interface PlayerSession extends Participant {
  /** From the verified game token. */
  readonly userId: string;
  /** The current connection, or the last one while disconnected. */
  client: Client;
  /** False while the slot is held for a player who lost their connection. */
  connected: boolean;
  /** While the slot is held: rejecting it gives the slot up. */
  hold?: Deferred<Client> | undefined;
  readonly rtt: RttTracker;
}

/** Somebody who was there at the start of the match. Kept until the summary, even if they leave. */
interface RosterEntry {
  readonly name: string;
  /** Null for a bot. */
  readonly userId: string | null;
  readonly weapon: Weapon;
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
   * Runs during matchmaking, before a room is created or a seat reserved. What it
   * returns becomes `client.auth`. Colyseus calls it without `this`.
   */
  static override async onAuth(token: string, options: unknown): Promise<PlayerIdentity> {
    return admit("arena", token, options);
  }

  override maxClients = MAX_PLAYERS;
  override patchRate = PATCH_MS;
  override state = new ArenaState();

  /** Protected for tests, which use other durations or skip phases. Nothing a client sends reaches it. */
  protected lifecycle = new MatchLifecycle();

  #seed = 0;
  #sim: GameState = createState(0);
  #match: MatchRecord | undefined;
  readonly #sessions = new Map<string, PlayerSession>();
  readonly #bots = new Map<string, Bot>();
  /** Bots so far, so that no id is used twice. */
  #botCount = 0;
  readonly #roster = new Map<string, RosterEntry>();
  #summary: MatchSummary | undefined;
  /** The server is stopping, which ends the match without a result. */
  #cutShort = false;
  readonly #history = new PositionHistory();
  #settings = DEFAULT_ROOM_SETTINGS;
  /** Passed from step 3 to step 4, and from step 4 to step 5, of the same tick. */
  #applied: AppliedInput[] = [];
  #shots: Shot[] = [];
  /** The players at the end of the last tick: where they were when the bullets of this tick set off. */
  #before: GameState["players"] = [];
  /** The bullets that started and ended in this tick, for the clients. */
  #started: BulletStart[] = [];
  #ended: BulletEnd[] = [];

  override messages = {
    [INPUT_MESSAGE]: (client: Client, message: unknown) => {
      const session = this.#sessions.get(client.sessionId);
      if (session && !this.#intake(client.sessionId, session, message)) this.kick(client, "schema");
    },
    [PONG_MESSAGE]: validate(pongMsgSchema, (client: Client, { id }) => {
      this.#sessions.get(client.sessionId)?.rtt.pong(id, performance.now());
    }),
  };

  override onCreate(options: unknown): void | Promise<void> {
    // Rooms created by the server itself (tests) skip onAuth, so the mode is checked here too.
    const mode = classicModeSchema.safeParse((options as { mode?: unknown } | undefined)?.mode);
    if (!mode.success) throw new ServerError(INVALID_JOIN_OPTIONS_CODE, "Invalid join options: mode");

    // From defineRooms, never from a client: checkJoinOptions refuses unknown options.
    const { interpDelayMs, region, serverVersion, botDifficulty } = { ...DEFAULT_ROOM_SETTINGS, ...(options as Partial<ArenaRoomSettings>) };
    this.#settings = { interpDelayMs, region, serverVersion, botDifficulty };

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
    liveRooms.add(this);
    countedRooms.add(this);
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

  /** What a private room answers when its code is looked up, also from another server process. */
  joinStatus(): JoinStatus {
    if (!this.acceptsPlayers) return "started";
    return super.hasReachedMaxClients() ? "full" : "open";
  }

  override onJoin(client: Client, options?: unknown): void {
    // A seat reserved before the match started, and used too late (R30-06-00).
    if (!this.acceptsPlayers) throw new ServerError(MATCH_STARTED_CODE, "This match has already started. Please join again.");
    const player = client.auth as PlayerIdentity | undefined;
    // Without an identity onAuth didn't run. Blocked: removed by an operator since it did.
    if (!player || isBlocked(player.userId)) throw new ServerError(GAME_TOKEN_REJECTED_CODE, "You can't join this room.");
    // As the client sent it: onAuth has checked it, but not when the server itself makes the room (tests).
    const picked = weaponSchema.default(DEFAULT_WEAPON).safeParse((options as { weapon?: unknown } | undefined)?.weapon);
    if (!picked.success) throw new ServerError(INVALID_JOIN_OPTIONS_CODE, "Invalid join options: weapon");
    this.#makeWayFor(player.userId);
    this.guard(client);
    this.#sim = addPlayer(this.#sim, client.sessionId, picked.data);
    this.#sessions.set(client.sessionId, { ...newParticipant(player.name), userId: player.userId, client, connected: true, rtt: new RttTracker() });
    this.lifecycle.playerJoined(this.#sim.tick);
    this.#showPlayer(client.sessionId, player.name, false, picked.data);
    this.#adjustBots(); // a human takes the place of a bot (R30-05-00)
    this.#publish();
    this.#playerLog(client).info({ players: this.#sessions.size, weapon: picked.data }, "player joined");
  }

  /**
   * Nobody plays twice in one room (R85-01-00): a match has one result per user. A slot
   * that is only held is given up for the new connection, as after reloading the page. This
   * is before the match, so there is nothing in it to lose.
   */
  #makeWayFor(userId: string): void {
    const already = [...this.#sessions.values()].find((session) => session.userId === userId);
    if (!already) return;
    if (already.connected) throw new ServerError(ALREADY_IN_ROOM_CODE, "You are in this room already, maybe in another tab.");
    this.#removePlayer(already.client, { replaced: true });
    already.hold?.reject(new Error("the player joined again"));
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
    session.hold = this.allowReconnection(client, RECONNECTION_WINDOW_S);
    session.hold.catch(() => undefined);
  }

  /**
   * The player is back: same slot, character, weapon, position and lastProcessedSeq, on a
   * fresh connection. They have missed the start of the bullets in flight, so they get those again.
   */
  override onReconnect(client: Client): void {
    const session = this.#sessions.get(client.sessionId);
    if (!session) throw new ServerError(CloseCode.FAILED_TO_RECONNECT, "This player is no longer in the room.");
    this.guard(client);
    session.hold = undefined;
    session.client = client;
    session.connected = true;
    session.credits.reset();
    session.overflow.reset();
    session.droppedThisTick = false;
    session.rtt.reset();
    const { bullets } = this.#sim.guns;
    if (bullets.length > 0) client.send(BULLET_START_MESSAGE, bullets.map(startOf));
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

  /**
   * An operator removes a player for good (S5-T17), also while their slot is only
   * held: the hold ends, so the token they would come back with stops working.
   */
  kickUser(userId: string): boolean {
    const theirs = [...this.#sessions.values()].filter((session) => session.userId === userId);
    for (const { client, connected, hold } of theirs) {
      if (connected) this.kick(client, "admin");
      else {
        this.#removePlayer(client, { kicked: "admin" });
        hold?.reject(new Error("removed by an operator"));
      }
    }
    return theirs.length > 0;
  }

  #removePlayer(client: Client, details: { code?: number | undefined; kicked?: KickReason; replaced?: boolean }): void {
    const session = this.#sessions.get(client.sessionId);
    if (!session) return;
    const log = this.#playerLog(client);
    this.#sessions.delete(client.sessionId);
    this.#removeCharacter(client.sessionId);
    this.#adjustBots(); // a bot takes the place of a human who leaves during the countdown
    log.info({ ...details, players: this.#sessions.size, droppedInputs: session.queue.dropped }, "player left");
  }

  #removeCharacter(id: string): void {
    this.#sim = removePlayer(this.#sim, id);
    this.state.players.delete(id);
  }

  #showPlayer(id: string, name: string, bot: boolean, weapon: Weapon): void {
    const player = new PlayerState();
    player.weapon = weapon;
    player.name = name;
    player.bot = bot;
    this.state.players.set(id, player);
  }

  /**
   * Adds or removes bots until there are BOT_FILL_TARGET participants (S5-T04,
   * S5-T05). From the start of the match on nobody is added or replaced any more,
   * and before the countdown there are no bots yet.
   */
  #adjustBots(): void {
    const { phase } = this.lifecycle;
    if (phase === "playing" || phase === "ended" || phase === "disposed") return;
    const humans = this.#sessions.size;
    const wanted = this.state.botsEnabled && humans > 0 && phase !== "waiting" ? Math.max(0, BOT_FILL_TARGET - humans) : 0;
    while (this.#bots.size > wanted) this.#removeBot([...this.#bots.keys()].at(-1)!);
    while (this.#bots.size < wanted) this.#addBot();
  }

  #addBot(): void {
    const id = `bot-${++this.#botCount}`;
    const taken = new Set([...this.#bots.values()].map((bot) => bot.name));
    // Which names come first depends on the seed, so rooms don't all have the same bots.
    const names = BOT_NAMES.map((_, i) => botDisplayName(BOT_NAMES[((this.#seed >>> 0) + i) % BOT_NAMES.length]!));
    const name = names.find((candidate) => !taken.has(candidate))!;
    // One after the other, so that the 5 bots of a lone player have all 5 weapons. Where it starts depends on the seed.
    const weapon = WEAPON_IDS[((this.#seed >>> 0) + this.#botCount) % WEAPON_IDS.length]!;
    this.#sim = addPlayer(this.#sim, id, weapon);
    this.#bots.set(id, { ...newParticipant(name), memory: createBotMemory(id, this.#seed, BOT_DIFFICULTIES[this.#settings.botDifficulty]) });
    this.#showPlayer(id, name, true, weapon);
  }

  #removeBot(id: string): void {
    this.#bots.delete(id);
    this.#removeCharacter(id);
  }

  #participant(id: string): Participant | undefined {
    return this.#sessions.get(id) ?? this.#bots.get(id);
  }

  /** A player's smoothed RTT in ms. Undefined until they answer a ping, so callers need a fallback. */
  smoothedRtt(sessionId: string): number | undefined {
    return this.#sessions.get(sessionId)?.rtt.smoothedMs;
  }

  /** The results, once the match has ended. */
  get matchSummary(): MatchSummary | undefined {
    return this.#summary;
  }

  /** The match being played or just finished. Undefined until it starts, and then the same until the room is gone. */
  get matchRecord(): MatchRecord | undefined {
    return this.#match;
  }

  /** For the live player counts. */
  get occupancy(): { humans: number; bots: number } {
    return { humans: [...this.#sessions.values()].filter((s) => s.connected).length, bots: this.#bots.size };
  }

  override onBeforeShutdown(): void {
    this.#cutShort = true;
    super.onBeforeShutdown();
  }

  /** `phase` is `disposed` after a full match, and otherwise the phase in which everyone left or the server stopped. */
  override onDispose(): void {
    liveRooms.remove(this);
    countedRooms.remove(this);
    if (this.lifecycle.phase === "playing" && this.#match && !this.#cutShort) this.#abandonMatch();
    this.log.info({ serverTick: this.#sim.tick, phase: this.lifecycle.phase }, "arena room disposed");
  }

  /**
   * One fixed simulation tick, in the order of SRS §7.2. Protected so tests can
   * observe or break it.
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

    this.#sendBullets();
    this.#publish();
    this.#kickOverflowing();
  }

  /** Step 1: each player and bot earns 1 input credit (S2-T01). */
  #earnCredits(): void {
    for (const bot of this.#bots.values()) bot.credits.earn();
    for (const session of this.#sessions.values()) if (session.connected) session.credits.earn();
  }

  /**
   * Step 2: during the match every bot decides on an input, which then takes the
   * same way as a human's (S5-T02). One that isn't valid costs the bot its place,
   * as it does a human.
   */
  #queueBotInputs(): void {
    if (this.lifecycle.phase !== "playing") return;
    for (const [id, bot] of this.#bots) {
      if (this.botInputs(id).some((input) => !this.#intake(id, bot, input))) {
        countRejection("schema");
        this.#ejectBot(id, "schema");
      }
    }
  }

  /** The inputs a bot sends in this tick. Protected for tests, which send others. */
  protected botInputs(id: string): readonly unknown[] {
    const bot = this.#bots.get(id)!;
    const [input, memory] = decide(this.#sim, bot.memory);
    bot.memory = memory;
    return input ? [input] : [];
  }

  /** Our own bug, so it is logged as an error. The match goes on without the bot. */
  #ejectBot(id: string, reason: KickReason): void {
    this.log.error({ botId: id, reason }, "bot removed");
    this.#removeBot(id);
  }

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
    this.#before = this.#sim.players;
    if (this.lifecycle.phase !== "playing") {
      this.#discardInputs();
      this.#sim = this.lifecycle.phase === "ended" ? idleTick(this.#sim) : step(this.#sim);
      return;
    }
    const first = new Map<string, InputMsg>();
    const extra: Array<[id: string, input: InputMsg]> = [];
    for (const { id } of this.#sim.players) {
      if (this.#sessions.get(id)?.connected === false) continue;
      const participant = this.#participant(id);
      if (!participant) continue;
      const { queue, credits } = participant;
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
    for (const [id, { queue, credits }] of [...this.#sessions, ...this.#bots]) {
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
  #resolveCombat(): void {
    this.#apply(advanceBullets(this.#sim, this.#before));
    this.#shots.sort((a, b) => (a.shooterId < b.shooterId ? -1 : 1));
    for (const shot of this.#shots) this.#resolveShot(shot);
  }

  /** Takes over what game-core did with the bullets. */
  #apply({ state, fired = [], ended }: { state: GameState; fired?: readonly Bullet[]; ended: readonly BulletEnd[] }): void {
    this.#sim = state;
    this.#started.push(...fired.map(startOf));
    this.#ended.push(...ended);
  }

  /** At most one message of each kind per tick, the starts first: a bullet can end in the tick it is fired in. */
  #sendBullets(): void {
    if (this.#started.length > 0) this.broadcast(BULLET_START_MESSAGE, this.#started);
    if (this.#ended.length > 0) this.broadcast(BULLET_END_MESSAGE, this.#ended);
    this.#started = [];
    this.#ended = [];
  }

  /**
   * A gun's bullets start where the shooter is now, with a head start for their delay.
   *
   * The laser starts where the shooter is now and is tested against where the
   * others were at the shooter's viewTick, within the rewind limit. That only
   * reads recorded copies; the damage goes to the target as they are now.
   */
  #resolveShot({ shooterId, aim, viewTick }: Shot): void {
    const { tick, players } = this.#sim;
    const shooter = players.find((p) => p.id === shooterId);
    if (!shooter?.alive) return;
    if (shooter.weapon !== "laser") return this.#apply(fireGun(this.#sim, shooterId, aim, headStartTicks(this.smoothedRtt(shooterId))));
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
    return this.lifecycle.next(this.#sim.tick, { slots: this.#sessions.size, connected, capacity: this.maxClients, botsEnabled: this.state.botsEnabled });
  }

  #enter(phase: MatchPhase): void {
    const from = this.lifecycle.phase;
    this.lifecycle.enter(phase, this.#sim.tick);
    if (phase === "playing") this.#startMatch();
    else this.#adjustBots(); // `filling` adds them, and going back to `waiting` removes them
    this.log.info({ from, to: phase, serverTick: this.#sim.tick, players: this.#sessions.size, bots: this.#bots.size }, "phase changed");
    if (phase === "disposed") this.closeRoom();
  }

  /** The countdown is over: closes the room to new players and starts the match with those who are in it. */
  #startMatch(): void {
    // An explicit lock: unlike the automatic one of a full room, it stays when a player leaves.
    this.lock().catch((error: Error) => this.report(error, "lock"));
    const { region, serverVersion } = this.#settings;
    this.#match = { id: newMatchId(), seed: this.#seed, map: ARENA_MAP.id, mode: this.state.mode, region, serverVersion, startedAt: new Date() };
    this.setMatchId(this.#match.id);
    this.#sim = startMatch(this.#sim);
    const weaponOf = new Map(this.#sim.players.map((p) => [p.id, p.weapon]));
    for (const [id, { name, userId }] of this.#sessions) this.#roster.set(id, { name, userId, weapon: weaponOf.get(id)! });
    for (const [id, { name }] of this.#bots) this.#roster.set(id, { name, userId: null, weapon: weaponOf.get(id)! });
    const { id: _id, ...details } = this.#match;
    this.log.info({ ...details, players: this.#sessions.size, bots: this.#bots.size }, "match started");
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
    this.#apply(clearBullets(this.#sim));
    this.#enter("ended");
    const { id: matchId, mode, map: mapId } = this.#match!;
    const { reason, durationMs, participants } = this.#finish();
    this.#summary = { matchId, mode, mapId, endReason: reason as MatchSummary["endReason"], durationMs, participants };
    this.broadcast(MATCH_SUMMARY_MESSAGE, this.#summary);
  }

  /** Every human has left, and Colyseus is closing the room under the bots: the match ends as it stands (Q-13). */
  #abandonMatch(): void {
    this.#sim = abandonMatch(this.#sim);
    this.#finish();
  }

  /** The result of everyone who was there at the start (S5-T08), logged and handed in to be recorded. Clients get no user ids. */
  #finish(): { reason: MatchEndReason; durationMs: number; participants: ParticipantSummary[] } {
    const match = this.#match!;
    const { startTick, end } = this.#sim.match!;
    const { reason, tick } = end!;
    const durationMs = Math.round(((tick - startTick) * 1000) / TICK_RATE);
    const participants = standings(this.#sim)
      .map((standing) => {
        const { name, userId, weapon } = this.#roster.get(standing.id)!;
        return { ...standing, name, bot: userId === null, weapon };
      })
      .sort((a, b) => a.placement - b.placement || (a.id < b.id ? -1 : 1));
    this.log.info({ reason, durationMs, participants: participants.map((p) => ({ ...p, userId: this.#roster.get(p.id)!.userId })) }, "match ended");

    const players = participants.map(({ id, name, bot, weapon, placement, score, eliminations, deaths, damageDealt }) => ({
      userId: this.#roster.get(id)!.userId,
      botName: bot ? name : null,
      weapon,
      placement,
      score,
      eliminations,
      deaths,
      damageDealt,
    }));
    submitResult({ ...match, endedAt: new Date(), durationMs, endReason: reason, players } satisfies MatchResult);
    return { reason, durationMs, participants };
  }

  /** Removes players, and bots, whose queue has kept overflowing for more than 2 s (S2-T03). */
  #kickOverflowing(): void {
    const tooLong = (participant: Participant) => {
      const dropped = participant.droppedThisTick;
      participant.droppedThisTick = false;
      return participant.overflow.update(dropped);
    };
    for (const session of this.#sessions.values()) if (tooLong(session)) this.kick(session.client, "queue_overflow");
    for (const [id, bot] of this.#bots) if (tooLong(bot)) this.#ejectBot(id, "queue_overflow");
  }

  /**
   * The only way an input gets into the game, for humans and bots alike: checked
   * against the protocol's schema and queued. False if it isn't valid.
   */
  #intake(id: string, participant: Participant, message: unknown): boolean {
    const parsed = inputMsgSchema.safeParse(message);
    if (!parsed.success) return false;
    if (participant.queue.push(parsed.data) !== "full") return true;
    countRejection("queue_full");
    participant.droppedThisTick = true;
    // Warn once per player; the totals are logged when the player leaves.
    if (participant.queue.dropped.full === 1) {
      this.log.warn({ sessionId: id, userId: this.#sessions.get(id)?.userId ?? null, limit: participant.queue.limit }, "input queue full: dropping inputs");
    }
    return true;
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
      player.ammo = p.ammo;
      player.reloadUntil = p.reloadUntil;
      player.recoil = p.recoil;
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
      if (!score) {
        scores.set(standing.id, (score = new ScoreState()));
        const { name, userId } = this.#roster.get(standing.id)!;
        score.name = name;
        score.bot = userId === null;
      }
      score.deaths = standing.deaths;
      score.damageDealt = standing.damageDealt;
      score.eliminations = standing.eliminations;
      score.score = standing.score;
      score.placement = standing.placement;
    }
  }

  #playerLog(client: Client) {
    return this.log.child({ sessionId: client.sessionId, userId: this.userIdOf(client) });
  }

  protected override userIdOf(client: Client): string | null {
    return this.#sessions.get(client.sessionId)?.userId ?? (client.auth as PlayerIdentity | undefined)?.userId ?? null;
  }
}

/** What clients are told about a bullet, once. */
function startOf({ id, shooterId, weapon, originX, originY, angle, firedAt, headStart }: Bullet): BulletStart {
  return { id, shooterId, weapon, x: originX, y: originY, angle, tick: firedAt, headStart };
}

function countBits(mask: number): number {
  let count = 0;
  for (let rest = mask; rest !== 0; rest &= rest - 1) count++;
  return count;
}
