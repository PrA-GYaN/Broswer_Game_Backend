/** The arena room without a network or a clock, for tests that need exact ticks. */
import { EventEmitter } from "node:events";
import type { Client } from "@colyseus/core";
import { CORE_MODE, INPUT_MESSAGE, type InputMsg } from "@pragyan0000/arena-protocol";
import type { RejectionReason } from "../src/rejections.js";
import { ArenaMatchRoom } from "../src/rooms/ArenaMatchRoom.js";
import type { KickReason } from "../src/rooms/ArenaRoom.js";
import { watchRejections } from "./helpers.js";

/** The real arena room, driven by hand: ticks run when a test calls runTick, and kicks can be only recorded. */
export class SimulatedRoom extends ArenaMatchRoom {
  readonly kicks: KickReason[] = [];
  removeOnKick = true;

  /** What smoothedRtt reports, by session id. Unset: undefined, as before the first pong. */
  readonly rtt = new Map<string, number>();

  static start(options: { interpDelayMs?: number } = {}): SimulatedRoom {
    const room = new SimulatedRoom();
    room.onCreate({ mode: CORE_MODE, ...options });
    return room;
  }
  override smoothedRtt(sessionId: string): number | undefined {
    return this.rtt.get(sessionId);
  }
  override setFixedTimestep(): void {}
  protected override kick(client: Client, reason: KickReason): void {
    this.kicks.push(reason);
    if (this.removeOnKick) super.kick(client, reason);
  }
  runTick(): void {
    this.tick();
  }
  join(sessionId: string) {
    const ref = Object.assign(new EventEmitter(), { readyState: 3, terminate: () => undefined });
    const client = { sessionId, ref, state: 1, reconnectionToken: "", leave: () => undefined, send: () => undefined } as unknown as Client;
    this.onJoin(client);
    return {
      client,
      state: this.state.players.get(sessionId)!,
      send: (msg: InputMsg) => this.messages[INPUT_MESSAGE].handler(client, msg, undefined as never),
    };
  }
}

/** Runs `body` and returns how much each rejection count rose. */
export function countsDuring(body: () => void): Record<RejectionReason, number> {
  const rises = watchRejections();
  body();
  return rises();
}
