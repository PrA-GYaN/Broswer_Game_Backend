/**
 * Who gets into a private room (ROOM-09, SRS §8.3, S5-T18), in both modes. The host creates
 * it and chooses whether bots play; its code, which works for 2 hours, is in
 * state.roomCode for the host to share. Matchmaking never finds it.
 */
import { ServerError } from "@colyseus/core";
import { ROOM_CODE_REJECTED_CODE, ROOM_CODE_TTL_S, privateJoinOptionsSchema, type Arena3dState, type ArenaState } from "@pragyan0000/arena-protocol";
import { z } from "zod";
import { currentAccess } from "../access/access.js";

interface PrivateRoom {
  readonly roomId: string;
  readonly state: ArenaState | Arena3dState;
  setPrivate(isPrivate: boolean): Promise<unknown>;
}

export class PrivateDoor {
  #codeExpiresAt = 0;
  #hostJoined = false;

  /** For onCreate. */
  async open(room: PrivateRoom, options: unknown): Promise<void> {
    const host = z.object({ bots: z.boolean() }).safeParse(options);
    // Somebody with a code asked Colyseus to create a room rather than to join one.
    if (!host.success) throw new ServerError(ROOM_CODE_REJECTED_CODE, "There is no room with this code.");
    await room.setPrivate(true);
    room.state.botsEnabled = host.data.bots;
    this.#codeExpiresAt = Date.now() + ROOM_CODE_TTL_S * 1000;
    room.state.roomCode = await currentAccess().roomCodes.claim(room.roomId);
  }

  /** For onJoin. The first one in is the host, who can't know the code yet. Everyone else needs it, even with the room's id. */
  pass(room: PrivateRoom, options: unknown, join: () => void): void {
    const guest = privateJoinOptionsSchema.safeParse(options);
    const isHost = !this.#hostJoined && !guest.success;
    if (!isHost && !(guest.success && guest.data.code === room.state.roomCode && Date.now() < this.#codeExpiresAt)) {
      throw new ServerError(ROOM_CODE_REJECTED_CODE, "This room code is not valid any more.");
    }
    join();
    this.#hostJoined = true;
  }
}
