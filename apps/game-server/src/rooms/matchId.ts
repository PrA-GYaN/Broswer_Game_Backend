/**
 * Match ids (S4-T12): UUIDv7 (RFC 9562), so ids sort in the order they were
 * created. The database will use that order for match history.
 *
 * A UUIDv7 starts with the time in ms, which leaves ids from the same millisecond
 * in random order. So the 12 bits after it are a counter here (RFC 9562, section
 * 6.2, method 1): random at the start of each millisecond, then one more for each
 * further id. If the counter runs out or the clock goes back, the time in the id
 * runs ahead of the clock instead. The order holds within one process.
 *
 * None of this touches the match's seeded RNG.
 */
import { randomBytes } from "node:crypto";

const COUNTER_MAX = 0xfff;

/** Returns a generator with a clock of its own. The server uses `newMatchId`; tests make theirs. */
export function createMatchIds(now: () => number = Date.now): () => string {
  let ms = -1;
  let counter = 0;
  return () => {
    const random = randomBytes(10);
    const time = now();
    if (time > ms) {
      ms = time;
      // The top bit starts at 0, which leaves room for at least 2048 more ids.
      counter = random.readUInt16BE(0) & 0x7ff;
    } else if (++counter > COUNTER_MAX) {
      ms++;
      counter = 0;
    }
    const hex =
      ms.toString(16).padStart(12, "0") +
      (0x7000 | counter).toString(16) +
      (0x8000 | (random.readUInt16BE(2) & 0x3fff)).toString(16) +
      random.toString("hex", 4);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
}

export const newMatchId = createMatchIds();
