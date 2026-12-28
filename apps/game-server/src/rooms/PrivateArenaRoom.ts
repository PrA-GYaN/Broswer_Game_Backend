/**
 * A private match (ROOM-09, SRS §8.3, S5-T18). The host creates it and chooses
 * whether bots play; its code, which works for 2 hours, is in state.roomCode for the
 * host to share. Matchmaking never finds it. Everything else is ArenaMatchRoom.
 */
import { ServerError, type Client } from "@colyseus/core";
import {
  PRIVATE_ARENA_ROOM,
  ROOM_CODE_REJECTED_CODE,
  ROOM_CODE_TTL_S,
  privateHostOptionsSchema,
  privateJoinOptionsSchema,
} from "@pragyan0000/arena-protocol";
import { z } from "zod";
import { currentAccess } from "../access/access.js";
import type { PlayerIdentity } from "../access/gameToken.js";
import { ArenaMatchRoom, admit } from "./ArenaMatchRoom.js";
import { MatchLifecycle, PRIVATE_PHASE_TICKS } from "./MatchLifecycle.js";

export class PrivateArenaRoom extends ArenaMatchRoom {
  static override async onAuth(token: string, options: unknown): Promise<PlayerIdentity> {
    return admit(PRIVATE_ARENA_ROOM, token, options, z.union([privateHostOptionsSchema, privateJoinOptionsSchema]));
  }

  protected override lifecycle = new MatchLifecycle(PRIVATE_PHASE_TICKS);
  #codeExpiresAt = 0;
  #hostJoined = false;

  override async onCreate(options: unknown): Promise<void> {
    const host = z.object({ bots: z.boolean() }).safeParse(options);
    // Somebody with a code asked Colyseus to create a room rather than to join one.
    if (!host.success) throw new ServerError(ROOM_CODE_REJECTED_CODE, "There is no room with this code.");
    await this.setPrivate(true);
    this.state.botsEnabled = host.data.bots;
    this.#codeExpiresAt = Date.now() + ROOM_CODE_TTL_S * 1000;
    this.state.roomCode = await currentAccess().roomCodes.claim(this.roomId);
    await super.onCreate(options);
  }

  /** The first one in is the host, who can't know the code yet. Everyone else needs it, even with the room's id. */
  override onJoin(client: Client, options?: unknown): void {
    const guest = privateJoinOptionsSchema.safeParse(options);
    const isHost = !this.#hostJoined && !guest.success;
    if (!isHost && !(guest.success && guest.data.code === this.state.roomCode && Date.now() < this.#codeExpiresAt)) {
      throw new ServerError(ROOM_CODE_REJECTED_CODE, "This room code is not valid any more.");
    }
    super.onJoin(client, options);
    this.#hostJoined = true;
  }
}
