/**
 * Machine-specific WebSocket routing on Fly.io (Spike Q1, ADR-010).
 *
 * Browsers cannot set the `fly-force-instance-id` header on a WebSocket
 * handshake. Instead the server inspects the upgrade request itself: Colyseus
 * clients connect to `/{processId}/{roomId}`, and every process records which
 * Fly machine it runs on in Redis. If the upgrade landed on the wrong machine,
 * the server answers with a `fly-replay: instance=<machine>` header and Fly
 * Proxy replays the upgrade on the right machine, before any handshake happens.
 *
 * `?fly_instance=<machine>` forces a target explicitly; the spike script uses it.
 */
import type { BeforeUpgradeHandler } from "@colyseus/core";

export const PROCESS_MACHINE_KEY = "arena:process-machine";

export interface MachineLookup {
  /** Returns the Fly machine id that owns `processId`, if known. */
  machineFor(processId: string): Promise<string | undefined>;
}

/** Fly machine ids are lowercase hex; reject anything else before it reaches a header. */
const MACHINE_ID = /^[0-9a-f]{8,32}$/;

export function targetFromUrl(url: URL): { processId?: string; forced?: string } {
  const forced = url.searchParams.get("fly_instance") ?? undefined;
  const [first] = url.pathname.split("/").filter(Boolean);
  return { processId: first, forced };
}

export function createFlyReplayHandler(
  selfMachineId: string | undefined,
  lookup: MachineLookup,
  log: (msg: string) => void = () => {},
): BeforeUpgradeHandler | undefined {
  // Not on Fly (local dev, CI): nothing to route.
  if (!selfMachineId) return undefined;

  return async (request) => {
    const url = new URL(request.url, "http://localhost");
    // A replayed request must never be replayed again (Fly forbids loops).
    if (request.headers.get("fly-replay-src")) return;

    const { processId, forced } = targetFromUrl(url);
    let target: string | undefined;
    if (forced && MACHINE_ID.test(forced)) target = forced;
    else if (processId) target = await lookup.machineFor(processId).catch(() => undefined);

    if (!target || target === selfMachineId || !MACHINE_ID.test(target)) return;

    log(`fly-replay: upgrade for ${url.pathname} -> machine ${target} (self ${selfMachineId})`);
    return new Response(null, {
      status: 307,
      headers: { "fly-replay": `instance=${target}` },
    });
  };
}
