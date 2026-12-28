/** Display names on the server: the protocol's rules plus the profanity filter (AUTH-06, S5-T13). */
import { randomInt } from "node:crypto";
import { DISPLAY_NAME_MAX, DISPLAY_NAME_MIN, displayNameSchema } from "@pragyan0000/arena-protocol";
import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from "obscenity";

const profanity = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });

/** Also finds words written with digits, repeated letters, or separators between the letters ("f_u-c k"). */
export function isProfane(name: string): boolean {
  if (profanity.hasMatch(name)) return true;
  const spelledOut = /(?:^|[ _-])(?:[A-Za-z0-9][ _-]+){2,}[A-Za-z0-9](?:$|[ _-])/.test(name);
  return profanity.hasMatch(name.replace(/[_-]+/g, " ")) || (spelledOut && profanity.hasMatch(name.replace(/[ _-]+/g, "")));
}

export type NameCheck = { readonly ok: true; readonly name: string } | { readonly ok: false; readonly problem: string };

/** Checks a name a player has chosen. `name` is the form to store. */
export function checkDisplayName(raw: unknown): NameCheck {
  const parsed = displayNameSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, problem: `The name ${parsed.error.issues[0]!.message}.` };
  return isProfane(parsed.data) ? { ok: false, problem: "This name is not allowed." } : { ok: true, name: parsed.data };
}

export function guestName(): string {
  return `Guest-${randomInt(100_000, 1_000_000)}`;
}

/**
 * The closest allowed name to the one a Google or GitHub account has: accents and
 * other characters go, and it is cut to size. Players can change it later.
 */
export function nameFromProvider(name: string): string {
  const plain = name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9 _-]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, DISPLAY_NAME_MAX);
  const checked = plain.length >= DISPLAY_NAME_MIN ? checkDisplayName(plain) : { ok: false as const };
  return checked.ok ? checked.name : `Player-${randomInt(100_000, 1_000_000)}`;
}
