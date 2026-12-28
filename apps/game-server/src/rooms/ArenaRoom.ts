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
 *
 * It also polices each connection (S2-T07, S2-T08, S2-T13). A room passes every
 * client to `guard` when it joins or reconnects; from then on a message that is
 * too large, too frequent or not valid ends in `kick`, the one way a client is
 * removed for misbehaving.
 */
import { randomUUID } from "node:crypto";
import {
  ClientState,
  CloseCode,
  Protocol,
  Room,
  ServerError,
  type Client,
  type RoomException,
  type RoomMethodName,
  type RoomOptions,
} from "@colyseus/core";
import { MAX_MESSAGES_PER_SECOND } from "@pragyan0000/arena-protocol";
import * as Sentry from "@sentry/node";
import { rootLogger, type Logger } from "../logger.js";
import { countRejection } from "../rejections.js";
import { MessageRate } from "./MessageRate.js";

/** `admin`: an operator removed the player (admin/kickChannel.ts). */
export type KickReason = "schema" | "queue_overflow" | "message_rate" | "message_size" | "admin";

/**
 * How long a kicked client gets to complete the WebSocket close handshake
 * before its socket is destroyed. Without this, `ws` waits 30 s, and behind
 * Render's proxy the handshake may never complete.
 */
export const KICK_CLOSE_GRACE_MS = 500;

/**
 * The Colyseus frames a client may send: room messages, the handshake reply,
 * leaving, and the SDK's own `room.ping()`. The rest (requests, raw bytes,
 * Colyseus inputs) would get past the message schemas, so they are refused.
 */
const ALLOWED_FRAMES: ReadonlySet<number | undefined> = new Set([Protocol.ROOM_DATA, Protocol.JOIN_ROOM, Protocol.LEAVE_ROOM, Protocol.PING]);

/** What `guard` and `kick` use of the `ws` socket behind a client. */
interface ClientSocket {
  readonly readyState: number;
  on(event: "message", listener: (data: Uint8Array) => void): void;
  on(event: "error", listener: (error: Error & { code?: string }) => void): void;
  once(event: "close", listener: () => void): void;
  removeAllListeners(event: "message"): void;
  terminate(): void;
}
const SOCKET_CLOSED = 3;

export abstract class ArenaRoom<T extends RoomOptions = RoomOptions> extends Room<T> {
  #log: Logger | undefined;
  #matchId: string | null = null;
  readonly #kicked = new WeakSet<Client>();

  /**
   * This room's logger. Every line carries roomName, roomId and matchId (null
   * until a match starts, and always in rooms without matches). Created on first
   * use, once Colyseus has assigned the room id.
   */
  protected get log(): Logger {
    this.#log ??= rootLogger().child({ roomName: this.roomName, roomId: this.roomId, matchId: this.#matchId });
    return this.#log;
  }

  /** From here on, log lines and Sentry events carry this match id. */
  protected setMatchId(matchId: string): void {
    this.#matchId = matchId;
    this.#log = undefined;
  }

  override onUncaughtException(error: RoomException, methodName: RoomMethodName): void {
    // A ServerError is a deliberate rejection sent to the client (for example
    // a failed onAuth), not a bug.
    if (error.cause instanceof ServerError) return;
    this.report(error, methodName);
  }

  /** Logs an error and sends it to Sentry. Colyseus' own hooks get here through onUncaughtException. */
  protected report(error: Error, roomMethod: string): void {
    this.log.error({ err: error.cause ?? error, roomMethod }, `room ${roomMethod} failed`);
    Sentry.withScope((scope) => {
      scope.setTags({ roomName: this.roomName, roomId: this.roomId, roomMethod, ...(this.#matchId ? { matchId: this.#matchId } : {}) });
      Sentry.captureException(error);
    });
  }

  /**
   * Enforces the message limits on a connection. Call it from onJoin and
   * onReconnect: both run before Colyseus starts listening for the client's
   * messages, so the checks here see every message first.
   */
  protected guard(client: Client): void {
    const rate = new MessageRate(MAX_MESSAGES_PER_SECOND);
    const socket = client.ref as unknown as ClientSocket;

    socket.on("message", (data) => {
      if (this.wasKicked(client)) return;
      // The SDK's automatic reply to the join handshake, not a message the client chose to send.
      if (data[0] === Protocol.JOIN_ROOM && client.state === ClientState.JOINING) return;
      if (!rate.accept(performance.now())) this.kick(client, "message_rate");
      else if (!ALLOWED_FRAMES.has(data[0])) this.kick(client, "schema");
    });

    // `ws` refuses a message over the transport's maxPayload, or a frame that breaks the
    // WebSocket protocol, without delivering it. A lost network is not reported here.
    socket.on("error", ({ code }) => {
      if (code === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH") this.kick(client, "message_size");
      else if (code?.startsWith("WS_ERR_")) this.kick(client, "schema");
    });

    // Colyseus answers a message of an unknown type, one it can't decode and one that fails
    // validate() by calling client.leave(WITH_ERROR) while the client is still in the room.
    // That only starts the close handshake, so turn it into a kick.
    const leave = client.leave.bind(client);
    client.leave = (code, data) => {
      if (code === CloseCode.WITH_ERROR && this.clients.some((c) => c === client) && !this.wasKicked(client)) this.kick(client, "schema");
      else leave(code, data);
    };
  }

  /** Whose connection this is, for the log. */
  protected userIdOf(_client: Client): string | null {
    return null;
  }

  /**
   * Removes a client for good. The room forgets them at once (`onKick`),
   * whatever their connection does; nothing more they send is handled, and
   * they can't reconnect. Kicking a client twice does nothing.
   */
  protected kick(client: Client, reason: KickReason): void {
    if (this.#kicked.has(client)) return;
    this.#kicked.add(client);
    if (reason === "schema") countRejection("schema");
    else if (reason === "message_rate" || reason === "message_size") countRejection("rate_limit");
    this.log.warn({ sessionId: client.sessionId, userId: this.userIdOf(client), reason }, "client kicked");

    // Colyseus drops messages from a leaving client, including any already buffered.
    client.state = ClientState.LEAVING;
    // The token the client holds stops working now, not when the socket closes.
    client.reconnectionToken = randomUUID();
    this.onKick(client, reason);

    const socket = client.ref as unknown as ClientSocket;
    socket.removeAllListeners("message");
    // WITH_ERROR also tells the SDK not to reconnect.
    client.leave(CloseCode.WITH_ERROR, `kicked: ${reason}`);
    if (socket.readyState === SOCKET_CLOSED) return;
    const timer = setTimeout(() => socket.terminate(), KICK_CLOSE_GRACE_MS);
    socket.once("close", () => clearTimeout(timer));
  }

  /**
   * Ends the room for everyone: closes each connection normally, holds no slots,
   * and Colyseus then disposes the room.
   *
   * Render's proxy doesn't pass on the close code. Its clients see a lost connection
   * (1006), up to 30 s later, and the SDK would keep trying to reconnect to a room that
   * is gone. So each client is first told to leave in a message, which does get through.
   */
  protected closeRoom(): void {
    for (const client of this.clients) client.raw(Uint8Array.of(Protocol.LEAVE_ROOM));
    void this.disconnect();
  }

  protected wasKicked(client: Client): boolean {
    return this.#kicked.has(client);
  }

  /** Removes a kicked client's game state. Rooms that hold any override it. */
  protected onKick(_client: Client, _reason: KickReason): void {}
}
