/** A private match of Classic (ROOM-09, S5-T18). Who gets in is in PrivateDoor; everything else is ArenaMatchRoom. */
import type { Client } from "@colyseus/core";
import { PRIVATE_ARENA_ROOM, privateHostOptionsSchema, privateJoinOptionsSchema } from "@pragyan0000/arena-protocol";
import { z } from "zod";
import type { PlayerIdentity } from "../access/gameToken.js";
import { ArenaMatchRoom, admit } from "./ArenaMatchRoom.js";
import { MatchLifecycle, PRIVATE_PHASE_TICKS } from "./MatchLifecycle.js";
import { PrivateDoor } from "./PrivateDoor.js";

export class PrivateArenaRoom extends ArenaMatchRoom {
  static override async onAuth(token: string, options: unknown): Promise<PlayerIdentity> {
    return admit(PRIVATE_ARENA_ROOM, token, options, z.union([privateHostOptionsSchema, privateJoinOptionsSchema]));
  }

  protected override lifecycle = new MatchLifecycle(PRIVATE_PHASE_TICKS);
  readonly #door = new PrivateDoor();

  override async onCreate(options: unknown): Promise<void> {
    await this.#door.open(this, options);
    await super.onCreate(options);
  }
  override onJoin(client: Client, options?: unknown): void {
    this.#door.pass(this, options, () => super.onJoin(client, options));
  }
}
