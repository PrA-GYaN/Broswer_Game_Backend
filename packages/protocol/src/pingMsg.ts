/**
 * Ping and pong (SRS §7.1, S2-T06): how the server measures each player's
 * round-trip time.
 *
 * Every second the server sends PingMsg. The client answers at once with a
 * PongMsg carrying the same id:
 *   room.onMessage(PING_MESSAGE, ({ id }) => room.send(PONG_MESSAGE, { id }));
 *
 * These are ordinary room messages, not Colyseus' own `room.ping()`, which
 * only lets the client measure. No timestamp is sent: the server keeps the
 * send time itself, so a client can't claim one.
 */
import { z } from "zod";
import { uint32 } from "./inputMsg.js";

/** Colyseus message type of PingMsg (server to client). */
export const PING_MESSAGE = "ping";
/** Colyseus message type of PongMsg (client to server). */
export const PONG_MESSAGE = "pong";

export const pingMsgSchema = z.strictObject({ id: uint32() });
export type PingMsg = z.infer<typeof pingMsgSchema>;

export const pongMsgSchema = z.strictObject({
  /** The id of the ping being answered. */
  id: uint32(),
});
export type PongMsg = z.infer<typeof pongMsgSchema>;
