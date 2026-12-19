/**
 * The authoritative arena room (S1-T10 to S1-T13, SRS §7.1, §7.2, §8.3).
 *
 * - The room owns the simulation: a game-core GameState, advanced by
 *   game-core's `step` exactly once per fixed 33.3 ms tick (30 Hz).
 * - Colyseus sends the ArenaState schema to clients at 20 Hz. `serverTick`
 *   changes every tick, so every patch carries it.
 * - Clients only send InputMsg, validated by the strict protocol schema. No
 *   message can set a position: positions are copied from the simulation.
 * - Rooms are grouped by `mode` (filterBy, see app.ts) and refuse a client
 *   with another PROTOCOL_VERSION before any room is created or joined.
 */
import { randomInt } from "node:crypto";
import { ServerError, validate, type Client } from "@colyseus/core";
import { TICK_RATE, addPlayer, createState, removePlayer, step, type GameState, type PlayerInput } from "@pragyan0000/arena-game-core";
import {
  ArenaState,
  INPUT_MESSAGE,
  PROTOCOL_MISMATCH_CODE,
  PROTOCOL_VERSION,
  PlayerState,
  arenaJoinOptionsSchema,
  gameModeSchema,
  inputMsgSchema,
  protocolMismatchMessage,
  type ArenaJoinOptions,
  type InputMsg,
} from "@pragyan0000/arena-protocol";
import { rootLogger } from "../logger.js";
import { ArenaRoom } from "./ArenaRoom.js";
import { InputQueue } from "./InputQueue.js";

/** At most 8 humans per room (SRS §8.3). */
export const MAX_PLAYERS = 8;
/** State patches per second (SRS §7.1). */
export const PATCH_RATE_HZ = 20;
export const PATCH_MS = 1000 / PATCH_RATE_HZ;
/** Inputs a player may have waiting (SRS §7.2); more are dropped and counted. */
export const INPUT_QUEUE_LIMIT = 10;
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

  #sim: GameState = createState(0);
  readonly #queues = new Map<string, InputQueue>();

  override messages = {
    [INPUT_MESSAGE]: validate(inputMsgSchema, (client: Client, input) => this.#receive(client, input)),
  };

  override onCreate(options: unknown): void {
    // Rooms created by the server itself (tests, later bots) skip onAuth, so the mode is checked here too.
    const mode = gameModeSchema.safeParse((options as { mode?: unknown } | undefined)?.mode);
    if (!mode.success) throw new ServerError(INVALID_JOIN_OPTIONS_CODE, "Invalid join options: mode");

    const seed = randomInt(0, 2 ** 32) | 0;
    this.#sim = createState(seed);
    this.state.mode = mode.data;
    // setFixedTimestep runs a whole number of fixed steps per timer firing,
    // using an accumulator: after a pause (GC, a slow tick) it runs the missed
    // steps at once, so the room stays at 30 ticks per second (R85-04).
    // 1000 / TICK_RATE is game-core's TICK_MS.
    this.setFixedTimestep(() => this.tick(), TICK_RATE);
    this.log.info({ mode: mode.data, seed, tickRateHz: TICK_RATE, patchRateHz: PATCH_RATE_HZ, maxPlayers: MAX_PLAYERS }, "arena room created");
  }

  override onJoin(client: Client): void {
    this.#sim = addPlayer(this.#sim, client.sessionId);
    this.#queues.set(client.sessionId, new InputQueue(INPUT_QUEUE_LIMIT));
    const player = new PlayerState();
    this.state.players.set(client.sessionId, player);
    this.#copyPlayers();
    this.#playerLog(client).info({ players: this.clients.length }, "player joined");
  }

  override onLeave(client: Client, code?: number): void {
    this.#sim = removePlayer(this.#sim, client.sessionId);
    const dropped = this.#queues.get(client.sessionId)?.dropped;
    this.#queues.delete(client.sessionId);
    this.state.players.delete(client.sessionId);
    this.#playerLog(client).info({ code, players: this.clients.length, droppedInputs: dropped }, "player left");
  }

  override onDispose(): void {
    this.log.info({ serverTick: this.#sim.tick }, "arena room disposed");
  }

  /**
   * One fixed simulation tick: take each player's oldest queued input, step
   * the game-core simulation once, then copy the result into the synchronised
   * state. Protected so tests can observe or break it.
   */
  protected tick(): void {
    const inputs = new Map<string, PlayerInput>();
    for (const [sessionId, queue] of this.#queues) {
      const input = queue.next();
      if (input === undefined) continue;
      inputs.set(sessionId, input);
      const player = this.state.players.get(sessionId);
      if (player) player.lastProcessedSeq = input.seq;
    }
    this.#sim = step(this.#sim, inputs);
    this.state.serverTick = this.#sim.tick;
    this.#copyPlayers();
  }

  #receive(client: Client, input: InputMsg): void {
    const queue = this.#queues.get(client.sessionId);
    if (!queue) return;
    // Warn once per player; the totals are logged when the player leaves.
    if (queue.push(input) === "full" && queue.dropped.full === 1) {
      this.#playerLog(client).warn({ limit: queue.limit }, "input queue full: dropping inputs");
    }
  }

  /** Copies positions from the simulation into the synchronised state: the only place positions are written. */
  #copyPlayers(): void {
    for (const p of this.#sim.players) {
      const player = this.state.players.get(p.id);
      if (!player) continue;
      player.x = p.x;
      player.y = p.y;
      player.vx = p.vx;
      player.vy = p.vy;
      player.aim = p.aim;
    }
  }

  #playerLog(client: Client) {
    return this.log.child({ sessionId: client.sessionId, userId: null });
  }
}
