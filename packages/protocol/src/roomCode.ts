/**
 * Private room codes (SRS §8.3, S5-T18).
 *
 * The host calls client.create(PRIVATE_ARENA_ROOM, privateHostOptions(bots)) and
 * reads the code from state.roomCode. Everyone else turns the code into a room
 * id with GET /api/rooms/:code and calls
 * client.joinById(roomId, privateJoinOptions(code)).
 */
import { z } from "zod";

/** Digits and capitals without the look-alikes 0 and O, and 1, I and L. */
export const ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const ROOM_CODE_LENGTH = 6;
/** A code works for 2 hours. */
export const ROOM_CODE_TTL_S = 2 * 60 * 60;

/** Accepts a code as people type it: small letters and spaces around it are fine. */
export const roomCodeSchema = z
  .string()
  .max(32)
  .transform((code) => code.trim().toUpperCase())
  .pipe(z.string().regex(new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`), "not a room code"));

/** The website path that joins a private room: append it to the site's address to share it. */
export function roomSharePath(code: string): string {
  return `/play?room=${code}`;
}
