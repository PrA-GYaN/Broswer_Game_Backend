/** Who may join, decided in one place for every room (AUTH-05, AUTH-11). */
import { ServerError } from "@colyseus/core";
import type { Ban } from "@arena/db";
import { ACCESS_UNAVAILABLE_CODE, BANNED_CODE, GAME_TOKEN_REJECTED_CODE } from "@pragyan0000/arena-protocol";
import { rootLogger } from "../logger.js";
import type { GameTokens, PlayerIdentity } from "./gameToken.js";
import type { RoomCodes } from "./roomCodes.js";

export interface Access {
  readonly tokens: Pick<GameTokens, "verify">;
  /** Rejects when the database doesn't answer. */
  readonly activeBan: (userId: string) => Promise<Ban | undefined>;
  readonly roomCodes: Pick<RoomCodes, "claim">;
}

let current: Access | undefined;

/** createGameServer sets this before the server listens. Until then nobody can join. */
export function setAccess(access: Access | undefined): void {
  current = access;
}
export function currentAccess(): Access {
  if (!current) throw new ServerError(ACCESS_UNAVAILABLE_CODE, "The server is not ready yet. Try again in a moment.");
  return current;
}

/**
 * Admits the holder of a valid game token who isn't banned, and throws a
 * ServerError for everyone else. The ban is checked here as well as when the
 * token is issued: a token stays valid for minutes after a ban. When the check
 * can't be made, nobody gets in.
 */
export async function authorisePlayer(token: unknown): Promise<PlayerIdentity> {
  const access = currentAccess();
  const player = await access.tokens.verify(token);
  if (!player) throw new ServerError(GAME_TOKEN_REJECTED_CODE, "The game token is missing, expired or not valid. Get a new one and try again.");
  let ban: Ban | undefined;
  try {
    ban = await access.activeBan(player.userId);
  } catch (error) {
    rootLogger().error({ err: error, userId: player.userId }, "ban check failed: refusing the player");
    throw new ServerError(ACCESS_UNAVAILABLE_CODE, "Your account can't be checked right now. Try again in a moment.");
  }
  if (ban) throw new ServerError(BANNED_CODE, bannedMessage(ban));
  return player;
}

/** The operator's reason stays in the database: it is written for other operators. */
export function bannedMessage({ expiresAt }: Ban): string {
  return expiresAt ? `This player is banned until ${expiresAt.toISOString()}.` : "This player is banned.";
}
