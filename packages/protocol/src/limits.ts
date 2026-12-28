/** Connection limits the server enforces and a client must stay within (SRS §7.8, §8.3). */

/** Largest message a client may send, in bytes, as framed by Colyseus. A larger one is a kick. */
export const MAX_MESSAGE_BYTES = 512;

/** Messages a connection may send within any one second (inputs, pongs, everything). One more is a kick. */
export const MAX_MESSAGES_PER_SECOND = 60;

/** How long a disconnected player's slot is held for them, in seconds. */
export const RECONNECTION_WINDOW_S = 20;
