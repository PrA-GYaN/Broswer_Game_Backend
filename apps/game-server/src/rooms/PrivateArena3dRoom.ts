/** A private match of the 3D mode. Who gets in is in PrivateDoor; everything else is Arena3dRoom. */
import type { Client } from "@colyseus/core";
import { map3dById, type Map3d } from "@pragyan0000/arena-game-core";
import { PRIVATE_ARENA_3D_ROOM, map3dIdSchema, private3dHostOptionsSchema, private3dJoinOptionsSchema } from "@pragyan0000/arena-protocol";
import { z } from "zod";
import type { PlayerIdentity } from "../access/gameToken.js";
import { Arena3dRoom } from "./Arena3dRoom.js";
import { MatchLifecycle, PRIVATE_PHASE_TICKS } from "./MatchLifecycle.js";
import { admit } from "./MatchRoom.js";
import { PrivateDoor } from "./PrivateDoor.js";

export class PrivateArena3dRoom extends Arena3dRoom {
  static override async onAuth(token: string, options: unknown): Promise<PlayerIdentity> {
    return admit(PRIVATE_ARENA_3D_ROOM, token, options, z.union([private3dHostOptionsSchema, private3dJoinOptionsSchema]));
  }

  protected override lifecycle = new MatchLifecycle(PRIVATE_PHASE_TICKS);
  readonly #door = new PrivateDoor();

  override async onCreate(options: unknown): Promise<void> {
    await this.#door.open(this, options);
    await super.onCreate(options);
  }
  /** The one the host has picked, or else any. onAuth has refused an unknown one. */
  protected override pickMap(options: unknown): Map3d {
    const picked = map3dIdSchema.safeParse((options as { map?: unknown } | undefined)?.map);
    return (picked.success && map3dById(picked.data)) || super.pickMap(options);
  }
  override onJoin(client: Client, options?: unknown): void {
    this.#door.pass(this, options, () => super.onJoin(client, options));
  }
}
