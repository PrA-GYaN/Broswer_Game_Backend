/**
 * Base class for every game-server room: reports room errors to Sentry,
 * tagged with the room (OBS-02), and gives the room a structured logger whose
 * lines all carry the room's id (OBS-01).
 *
 * Defining onUncaughtException makes Colyseus wrap room hooks, message
 * handlers and clock timers in try/catch and pass the errors here. Without it,
 * an onMessage error is only logged (Sentry never sees it) and a timer error
 * stops the process, ending every match on it.
 *
 * A tick that throws every frame doesn't flood Sentry: its default Dedupe
 * integration drops an event identical to the one before it.
 */
import { Room, ServerError, type RoomException, type RoomMethodName, type RoomOptions } from "@colyseus/core";
import * as Sentry from "@sentry/node";
import { rootLogger, type Logger } from "../logger.js";

export abstract class ArenaRoom<T extends RoomOptions = RoomOptions> extends Room<T> {
  #log?: Logger;

  /**
   * This room's logger. Every line carries roomName, roomId and matchId (a
   * null placeholder until match records arrive in S4). Created on first use,
   * once Colyseus has assigned the room id.
   */
  protected get log(): Logger {
    this.#log ??= rootLogger().child({ roomName: this.roomName, roomId: this.roomId, matchId: null });
    return this.#log;
  }

  override onUncaughtException(error: RoomException, methodName: RoomMethodName): void {
    // A ServerError is a deliberate rejection sent to the client (for example
    // a failed onAuth), not a bug.
    if (error.cause instanceof ServerError) return;
    this.log.error({ err: error.cause ?? error, roomMethod: methodName }, `room ${methodName} failed`);
    Sentry.withScope((scope) => {
      scope.setTags({ roomName: this.roomName, roomId: this.roomId, roomMethod: methodName });
      Sentry.captureException(error);
    });
  }
}
