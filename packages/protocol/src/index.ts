/**
 * protocol: message types, Zod schemas, protocol version (SRS §6).
 * Sprint 0 skeleton. Real input/state schemas arrive in Sprint 1.
 */
import { z } from "zod";

export const PROTOCOL_VERSION = 0;

/** Name of the hello-world room registered by the Sprint 0 game server. */
export const HELLO_ROOM = "hello";

export const helloMessageSchema = z.strictObject({
  greeting: z.string().max(64),
});
export type HelloMessage = z.infer<typeof helloMessageSchema>;
