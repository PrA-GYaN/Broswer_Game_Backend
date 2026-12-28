/**
 * `pnpm keys:new [key id]`: prints new values for the secrets in .env.example. The
 * output is secret: put it in .env or the Render dashboard, and nowhere else.
 */
import { generateKeyPairSync, randomBytes } from "node:crypto";

const kid = process.argv[2] ?? `k${new Date().toISOString().slice(0, 10).replaceAll("-", "")}`;
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const body = (der: Buffer) => der.toString("base64");
console.log(`BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}
GAME_TOKEN_KID=${kid}
GAME_TOKEN_PRIVATE_KEY=${body(privateKey.export({ format: "der", type: "pkcs8" }))}
GAME_TOKEN_PUBLIC_KEYS=${JSON.stringify({ [kid]: body(publicKey.export({ format: "der", type: "spki" })) })}`);
