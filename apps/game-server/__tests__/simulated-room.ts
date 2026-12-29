/** The arena room without a network or a clock, for tests that need exact ticks. */
import { EventEmitter } from "node:events";
import type { Client } from "@colyseus/core";
import { CORE_MODE, INPUT_MESSAGE, type InputMsg, type MatchPhase, type Weapon } from "@pragyan0000/arena-protocol";
import type { RejectionReason } from "../src/rejections.js";
import { ArenaMatchRoom, type ArenaRoomSettings } from "../src/rooms/ArenaMatchRoom.js";
import type { KickReason } from "../src/rooms/ArenaRoom.js";
import { watchRejections } from "./helpers.js";

/** The real arena room, driven by hand: ticks run when a test calls runTick, and kicks can be only recorded. */
export class SimulatedRoom extends ArenaMatchRoom {
  readonly kicks: KickReason[] = [];
  removeOnKick = true;

  /** What smoothedRtt reports, by session id. Unset: undefined, as before the first pong. */
  readonly rtt = new Map<string, number>();

  /** How often the room locked and closed itself. There is no matchmaker here to do it. */
  locks = 0;
  closed = false;
  #practice = false;

  /** A room as the server creates it: it waits for players. Bots only play if the test asks for them. */
  static start({ bots = false, ...options }: Partial<ArenaRoomSettings> & { bots?: boolean } = {}): SimulatedRoom {
    const room = new SimulatedRoom();
    void room.onCreate({ mode: CORE_MODE, ...options });
    room.state.botsEnabled = bots;
    return room;
  }

  /**
   * A room for testing movement and combat alone: players can join and act at any
   * time, and there is no zone, pickup, score or end.
   */
  static practice(options: Partial<ArenaRoomSettings> = {}): SimulatedRoom {
    const room = SimulatedRoom.start(options);
    room.#practice = true;
    room.lifecycle.enter("playing", 0);
    return room;
  }
  protected override get acceptsPlayers(): boolean {
    return this.#practice || super.acceptsPlayers;
  }
  override lock(): Promise<void> {
    this.locks++;
    return Promise.resolve();
  }
  override disconnect(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
  override smoothedRtt(sessionId: string): number | undefined {
    return this.rtt.get(sessionId);
  }
  override setFixedTimestep(): void {}
  /** What the room sent to everyone, by message type. */
  readonly sent: Array<[type: string, message: unknown]> = [];
  override broadcast(type: unknown, message?: unknown): void {
    this.sent.push([String(type), message]);
  }
  /** Replaces what bots send, by bot id. */
  botOverride: ((id: string) => readonly unknown[]) | undefined;
  protected override botInputs(id: string): readonly unknown[] {
    return this.botOverride?.(id) ?? super.botInputs(id);
  }
  protected override kick(client: Client, reason: KickReason): void {
    this.kicks.push(reason);
    if (this.removeOnKick) super.kick(client, reason);
  }
  /** Runs one tick. A closed room has none left: throwing keeps a test from waiting for one forever. */
  runTick(): void {
    if (this.closed) throw new Error("the room is closed");
    this.tick();
  }
  runTicks(count: number): void {
    for (let i = 0; i < count; i++) this.runTick();
  }
  /** Runs until the room enters `phase`, and returns how many ticks that took. */
  runUntil(phase: MatchPhase, limit = 6_000): number {
    for (let n = 0; n <= limit; n++) {
      if (this.state.phase === phase) return n;
      this.runTick();
    }
    throw new Error(`still ${this.state.phase} after ${limit} ticks`);
  }
  join(sessionId: string, userId = `user-${sessionId}`, weapon?: Weapon) {
    const ref = Object.assign(new EventEmitter(), { readyState: 3, terminate: () => undefined });
    const received: Array<[type: string, message: unknown]> = [];
    const client = { sessionId, ref, auth: { userId, name: `Name ${sessionId}` }, state: 1, reconnectionToken: "", leave: () => undefined, send: (type: string, message: unknown) => void received.push([type, message]) } as unknown as Client;
    this.onJoin(client, { weapon });
    return {
      client,
      /** What the room sent to this player alone. */
      received,
      state: this.state.players.get(sessionId)!,
      send: (msg: InputMsg) => this.messages[INPUT_MESSAGE](client, msg),
    };
  }
}

/** Runs `body` and returns how much each rejection count rose. */
export function countsDuring(body: () => void): Record<RejectionReason, number> {
  const rises = watchRejections();
  body();
  return rises();
}
