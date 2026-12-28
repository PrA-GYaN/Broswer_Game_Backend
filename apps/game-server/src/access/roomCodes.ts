/** Codes of private rooms (SRS §8.3, §9.3, S5-T18), in Redis so that any server process can look one up. */
import { randomInt } from "node:crypto";
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, ROOM_CODE_TTL_S } from "@pragyan0000/arena-protocol";
import type { Redis } from "ioredis";

const codeKey = (code: string) => `room:code:${code}`;
/** Outlives the code by a day, to tell "expired" from "never existed". */
const usedKey = (code: string) => `room:code-used:${code}`;
const USED_TTL_S = ROOM_CODE_TTL_S + 24 * 60 * 60;
const MAX_ATTEMPTS = 10;

export function randomRoomCode(): string {
  return Array.from({ length: ROOM_CODE_LENGTH }, () => ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)]).join("");
}

export type CodeLookup = { readonly roomId: string } | "unknown" | "expired";

export class RoomCodes {
  constructor(
    private readonly redis: Pick<Redis, "set" | "mget">,
    private readonly generate: () => string = randomRoomCode,
  ) {}

  /** Reserves a new code for a room. A code that is in use is never given out again: it tries another. */
  async claim(roomId: string): Promise<string> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const code = this.generate();
      if ((await this.redis.set(codeKey(code), roomId, "EX", ROOM_CODE_TTL_S, "NX")) !== "OK") continue;
      await this.redis.set(usedKey(code), "1", "EX", USED_TTL_S);
      return code;
    }
    throw new Error(`No free room code in ${MAX_ATTEMPTS} attempts.`);
  }

  async find(code: string): Promise<CodeLookup> {
    const [roomId, used] = await this.redis.mget(codeKey(code), usedKey(code));
    if (roomId) return { roomId };
    return used ? "expired" : "unknown";
  }
}
