/** Game tokens and access checks for tests that need no database: keys made on the spot, bans in memory. */
import { generateKeyPairSync } from "node:crypto";
import type { Ban } from "@arena/db";
import { setAccess } from "../src/access/access.js";
import { createGameTokens, type GameTokenEnv } from "../src/access/gameToken.js";
import { RoomCodes } from "../src/access/roomCodes.js";

export function newKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
    publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
}

export function tokenEnv(overrides: Partial<GameTokenEnv> = {}): GameTokenEnv {
  const { privateKey, publicKey } = newKeyPair();
  return { GAME_TOKEN_PRIVATE_KEY: privateKey, GAME_TOKEN_KID: "test", GAME_TOKEN_PUBLIC_KEYS: { test: publicKey }, GAME_TOKEN_AUDIENCE: "game", ...overrides };
}

export const TEST_TOKEN_ENV = tokenEnv();
export const testTokens = createGameTokens(TEST_TOKEN_ENV);

let players = 0;
/** A token as POST /api/game-token would issue it, by default for a new player each time. */
export async function tokenFor(userId = `user-${++players}`, name = "Tester"): Promise<string> {
  return (await testTokens.issue({ userId, name })).token;
}

/** The two Redis commands RoomCodes uses, on a Map. Expiry only happens when a test says so. */
export function fakeCodeStore() {
  const values = new Map<string, string>();
  return {
    values,
    redis: {
      set: async (key: string, value: string, ...options: unknown[]) => {
        if (options.includes("NX") && values.has(key)) return null;
        values.set(key, value);
        return "OK" as const;
      },
      mget: async (...keys: string[]) => keys.map((key) => values.get(key) ?? null),
    } as unknown as ConstructorParameters<typeof RoomCodes>[0],
  };
}

/** Lets holders of tokenFor() tokens in. `bans` can be changed at any time. */
export function useTestAccess() {
  const bans = new Map<string, Ban>();
  const store = fakeCodeStore();
  const roomCodes = new RoomCodes(store.redis);
  setAccess({ tokens: testTokens, activeBan: async (userId) => bans.get(userId), roomCodes });
  return { bans, roomCodes, codes: store.values };
}
