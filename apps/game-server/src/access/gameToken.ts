/**
 * Game tokens (SRS §10, AUTH-03 to AUTH-05, ADR-008): a JWT signed with Ed25519 that
 * lets its holder join rooms for 5 minutes. The server checks it by itself, with
 * the public key its `kid` names. To change keys, publish the new public key next
 * to the old one, switch GAME_TOKEN_KID, and drop the old key 5 minutes later.
 */
import { createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import type { GameServerEnv } from "@arena/config/env";
import { SignJWT, errors, jwtVerify } from "jose";
import { z } from "zod";

export const GAME_TOKEN_TTL_S = 5 * 60;
/** How far the clocks of the issuing and the checking server may be apart. */
export const CLOCK_TOLERANCE_S = 5;
const MAX_TOKEN_LENGTH = 2_048;

/** Who a verified token belongs to. Rooms know players only by this, never by anything in the join options. */
export interface PlayerIdentity {
  readonly userId: string;
  readonly name: string;
}

export interface GameTokens {
  issue(player: PlayerIdentity): Promise<{ token: string; expiresAt: Date }>;
  /** Undefined if the token is missing, expired, for another audience, signed with another key, or anything but one of ours. */
  verify(token: unknown): Promise<PlayerIdentity | undefined>;
}

export type GameTokenEnv = Pick<GameServerEnv, "GAME_TOKEN_PRIVATE_KEY" | "GAME_TOKEN_KID" | "GAME_TOKEN_PUBLIC_KEYS" | "GAME_TOKEN_AUDIENCE">;

const claimsSchema = z.object({ sub: z.string().min(1), name: z.string().min(1) });

/** Throws if a key is not an Ed25519 key, or if the private key doesn't belong to the public key of its kid. */
export function createGameTokens(env: GameTokenEnv, now: () => number = Date.now): GameTokens {
  const publicKeys = new Map(Object.entries(env.GAME_TOKEN_PUBLIC_KEYS).map(([kid, body]) => [kid, readKey(`GAME_TOKEN_PUBLIC_KEYS (${kid})`, () => createPublicKey({ key: Buffer.from(body, "base64"), format: "der", type: "spki" }))]));
  const privateKey = readKey("GAME_TOKEN_PRIVATE_KEY", () => createPrivateKey({ key: Buffer.from(env.GAME_TOKEN_PRIVATE_KEY, "base64"), format: "der", type: "pkcs8" }));
  const kid = env.GAME_TOKEN_KID;
  if (!publicKeys.get(kid)?.equals(createPublicKey(privateKey))) {
    throw new Error(`GAME_TOKEN_PRIVATE_KEY does not belong to the public key "${kid}" in GAME_TOKEN_PUBLIC_KEYS.`);
  }

  return {
    async issue({ userId, name }) {
      const iat = Math.floor(now() / 1000);
      const exp = iat + GAME_TOKEN_TTL_S;
      const token = await new SignJWT({ name })
        .setProtectedHeader({ alg: "EdDSA", kid, typ: "JWT" })
        .setSubject(userId)
        .setAudience(env.GAME_TOKEN_AUDIENCE)
        .setIssuedAt(iat)
        .setExpirationTime(exp)
        .sign(privateKey);
      return { token, expiresAt: new Date(exp * 1000) };
    },

    async verify(token) {
      if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return undefined;
      try {
        const { payload } = await jwtVerify(
          token,
          (header) => {
            const key = header.kid === undefined ? undefined : publicKeys.get(header.kid);
            if (!key) throw new errors.JWKSNoMatchingKey();
            return key;
          },
          { algorithms: ["EdDSA"], audience: env.GAME_TOKEN_AUDIENCE, clockTolerance: CLOCK_TOLERANCE_S, currentDate: new Date(now()), requiredClaims: ["sub", "iat", "exp"] },
        );
        const claims = claimsSchema.safeParse(payload);
        return claims.success ? { userId: claims.data.sub, name: claims.data.name } : undefined;
      } catch (error) {
        if (error instanceof errors.JOSEError) return undefined;
        throw error;
      }
    },
  };
}

function readKey(variable: string, read: () => KeyObject): KeyObject {
  let key: KeyObject | undefined;
  try {
    key = read();
  } catch {
    // Node's message is no help here, and the value must not be shown.
  }
  if (key?.asymmetricKeyType !== "ed25519") throw new Error(`${variable} is not an Ed25519 key. Make a pair with: pnpm keys:new`);
  return key;
}
