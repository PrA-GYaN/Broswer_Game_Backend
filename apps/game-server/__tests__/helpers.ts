/** Helpers shared by the room integration tests. */
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import type { ColyseusTestServer } from "@colyseus/testing";
import type { InputMsg } from "@pragyan0000/arena-protocol";
import { rejectionCounts, type RejectionReason } from "../src/rejections.js";
import { ArenaMatchRoom } from "../src/rooms/ArenaMatchRoom.js";
import { MatchLifecycle } from "../src/rooms/MatchLifecycle.js";
import { PrivateArenaRoom } from "../src/rooms/PrivateArenaRoom.js";

/**
 * A room for testing connections, movement and combat over real sockets: players
 * can join and act at any time, and there is no zone, pickup, score or end.
 * Records, for every tick that applied inputs, each player's lastProcessedSeq.
 */
export class ProbeArenaRoom extends ArenaMatchRoom {
  override onCreate(options: unknown): void {
    void super.onCreate(options);
    this.lifecycle.enter("playing", 0);
  }
  protected override get acceptsPlayers(): boolean {
    return true;
  }
  readonly applied: number[] = [];
  protected override tick(): void {
    const before = new Map<string, number>();
    for (const [id, p] of this.state.players) before.set(id, p.lastProcessedSeq);
    super.tick();
    for (const [id, p] of this.state.players) if (p.lastProcessedSeq !== before.get(id)) this.applied.push(p.lastProcessedSeq);
  }
}

const QUICK_PHASES = { waiting: 30, countdown: 30, waitingAlone: 30, countdownAlone: 30, ended: 30 };

/** The production room without bots, for matches in which every participant is a client of the test. */
export class HumansOnlyRoom extends ArenaMatchRoom {
  override onCreate(options: unknown): void {
    void super.onCreate(options);
    this.state.botsEnabled = false;
  }
}
/** The same with shorter waits: 1 s for players, a 1 s countdown and 1 s of results. */
export class QuickArenaRoom extends HumansOnlyRoom {
  protected override lifecycle = new MatchLifecycle(QUICK_PHASES);
}
/** The production room, bots included, with the shorter waits. */
export class QuickBotRoom extends ArenaMatchRoom {
  protected override lifecycle = new MatchLifecycle(QUICK_PHASES);
}
export class QuickPrivateRoom extends PrivateArenaRoom {
  protected override lifecycle = new MatchLifecycle(QUICK_PHASES);
}

export type TestClient = Awaited<ReturnType<ColyseusTestServer["sdk"]["joinOrCreate"]>>;

export const input = (seq: number, x: -1 | 0 | 1, extra: object = {}): InputMsg => ({ seq, move: { x, y: 0 }, aim: 0, actions: 0, viewTick: 0, ...extra });

/** Busy-waits, blocking the event loop like a long GC pause would. */
export function block(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    // spin
  }
}

/** Starts watching the process-wide rejection counts; the result says how much each has risen since. */
export function watchRejections(): () => Record<RejectionReason, number> {
  const before = rejectionCounts();
  return () => {
    const rises = Object.entries(rejectionCounts()).map(([reason, count]) => [reason, count - before[reason as RejectionReason]]);
    return Object.fromEntries(rises) as Record<RejectionReason, number>;
  };
}

/** The WebSocket under an SDK client, for sending frames the SDK never would. */
export function rawSocket(client: TestClient): { send(data: Uint8Array): void } {
  return (client.connection as unknown as { transport: { ws: { send(data: Uint8Array): void } } }).transport.ws;
}

/**
 * A TCP proxy in front of the test server, for connections that fail in ways a
 * client can't cause itself. Point an SDK client at `port` to go through it.
 */
export async function startProxy(targetPort: number) {
  const links = new Map<string, { client: Socket; server: Socket }>();
  const all = new Set<Socket>();
  const proxy = createServer((client) => {
    const server = connect(targetPort, "127.0.0.1");
    for (const socket of [client, server]) {
      all.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => all.delete(socket));
    }
    // The WebSocket upgrade request names the session. It may come on a kept-alive HTTP
    // connection, after a matchmaking request, so look until it is found.
    const findSession = (chunk: Buffer) => {
      const sessionId = /^GET \S*[?&]sessionId=([^&\s]+)/m.exec(chunk.toString("latin1"))?.[1];
      if (!sessionId) return;
      links.set(sessionId, { client, server });
      client.off("data", findSession);
    };
    client.on("data", findSession);
    client.pipe(server);
    server.pipe(client);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  return {
    port: (proxy.address() as AddressInfo).port,
    /** The network is lost: both ends just see the connection break, with no close frame. */
    cut(sessionId: string): void {
      const link = links.get(sessionId)!;
      link.client.destroy();
      link.server.destroy();
    },
    /** Nothing from the server reaches the client any more, close frames included, so it never answers one. */
    muteServer(sessionId: string): void {
      const link = links.get(sessionId)!;
      link.server.unpipe(link.client);
      link.server.resume();
    },
    close(): void {
      for (const socket of all) socket.destroy();
      proxy.close();
    },
  };
}
