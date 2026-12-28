/**
 * Keeps secrets out of logs and error reports (R40-06-00). Everything the server
 * writes to its log or sends to Sentry passes through `scrub`, whoever wrote the
 * message, so a library that logs a request can't leak a token either.
 */

/** Variables whose values must never appear anywhere. */
const SECRET_VARIABLES = ["BETTER_AUTH_SECRET", "GOOGLE_CLIENT_SECRET", "GITHUB_CLIENT_SECRET", "GAME_TOKEN_PRIVATE_KEY", "DATABASE_URL", "REDIS_URL"];

const PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  // A signed token (JWT): game tokens and the providers' id tokens.
  [/eyJ[\w-]{5,}\.[\w-]+\.[\w-]*/g, "[token]"],
  [/\b(bearer|basic)\s+[^\s"',\\]+/gi, "$1 [token]"],
  // A Better Auth session token with its signature, as in cookies and set-auth-token.
  [/\b[A-Za-z0-9]{32}\.[A-Za-z0-9+/%_-]{40,}={0,2}/g, "[token]"],
  // Query parameters and form fields: the Colyseus SDK puts the token in the WebSocket URL.
  [/\b(_authToken|reconnectionToken|access_token|refresh_token|id_token|client_secret|code|state)=[^&\s"'\\]+/g, "$1=[removed]"],
  // The password in a connection string.
  [/(\w+:\/\/[^:/@\s"]*:)[^@/\s"]+@/g, "$1[removed]@"],
];

export type Scrub = (text: string) => string;

export function createScrub(env: Record<string, string | undefined> = {}): Scrub {
  const secrets = SECRET_VARIABLES.map((name) => env[name])
    .filter((value) => value !== undefined && value.length >= 8)
    .flatMap((value) => [value!, JSON.stringify(value).slice(1, -1)]);
  return (text) => {
    let clean = text;
    for (const secret of secrets) clean = clean.replaceAll(secret, "[secret]");
    for (const [pattern, replacement] of PATTERNS) clean = clean.replace(pattern, replacement);
    return clean;
  };
}
