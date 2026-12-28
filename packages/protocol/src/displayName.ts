/**
 * Display name rules that both sides can check (AUTH-06, S5-T13). The server
 * also runs a profanity filter, so a name that passes here can still be refused.
 */
import { z } from "zod";

export const DISPLAY_NAME_MIN = 3;
export const DISPLAY_NAME_MAX = 16;

/**
 * Compatibility characters become the plain ones (NFKC: "Ｎｏｖａ" is "Nova"), runs of
 * white space become one space, and none is left at the ends.
 */
export function normalizeDisplayName(name: string): string {
  return name.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

/**
 * Only ASCII letters, digits, single spaces, "_" and "-". This leaves no look-alike
 * letters from other alphabets, no invisible characters, and no brackets, so nobody
 * can pose as a [BOT]. It needs at least one letter.
 */
export const displayNameSchema = z
  .string()
  .max(200)
  .transform(normalizeDisplayName)
  .pipe(
    z
      .string()
      .min(DISPLAY_NAME_MIN, `must have at least ${DISPLAY_NAME_MIN} characters`)
      .max(DISPLAY_NAME_MAX, `must have at most ${DISPLAY_NAME_MAX} characters`)
      .regex(/^[A-Za-z0-9 _-]+$/, "may only have the letters A to Z, digits, spaces, _ and -")
      .regex(/[A-Za-z]/, "must have at least one letter"),
  );
