/** Convert the public game-server WebSocket URL into its HTTP(S) origin. */
export function gameServerHttpUrl(wsUrl: string | undefined): string | undefined {
  if (!wsUrl) return undefined;
  try {
    const url = new URL(wsUrl);
    if (url.protocol === "wss:") url.protocol = "https:";
    else if (url.protocol === "ws:") url.protocol = "http:";
    else return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}
