/**
 * InputMsg (SRS §7.3, S1-T09): what a client sends once per client tick.
 *
 * The schema is strict: an unknown field, a missing field or an out-of-range
 * value fails validation, and the game server rejects the message. There is no
 * way to send a position (S1-T12): the server's simulation is the only thing
 * that moves players.
 */
import { z } from "zod";

/** Colyseus message type for InputMsg. */
export const INPUT_MESSAGE = "input";

/** Bits of InputMsg.actions. */
export const Action = {
  FIRE: 1,
  DASH: 2,
  /** Laser only. */
  SHIELD: 4,
  /** Guns only. An empty magazine is reloaded without it. */
  RELOAD: 8,
} as const;
export type Action = (typeof Action)[keyof typeof Action];

/** Every action bit set: the largest valid `actions` value. */
export const ALL_ACTIONS = Action.FIRE | Action.DASH | Action.SHIELD | Action.RELOAD;

export const UINT32_MAX = 0xffff_ffff;

export const uint32 = () => z.number().int().min(0).max(UINT32_MAX);

/** One movement axis from WASD: -1, 0 or 1 (SRS §7.3). */
const axis = () => z.number().int().min(-1).max(1);

export const inputMsgSchema = z.strictObject({
  /** +1 per client tick. */
  seq: uint32(),
  /** Direction from WASD; y grows downwards (W is y = -1). */
  move: z.strictObject({ x: axis(), y: axis() }),
  /** Aim angle in radians. -π and π themselves are accepted. */
  aim: z.number().min(-Math.PI).max(Math.PI),
  /** Bitmask of Action values. */
  actions: z.number().int().min(0).max(ALL_ACTIONS),
  /**
   * The serverTick at which the client was drawing the other players, rounded to
   * a whole tick. The server judges a shot against where they were at that tick,
   * within a limit (lag compensation, S3). Laser only: bullets are not rewound (S7).
   */
  viewTick: uint32(),
});
export type InputMsg = z.infer<typeof inputMsgSchema>;
