/**
 * What guns cost (R30-20-00): bytes per player, and CPU time of the server, with 8
 * players who move, turn and fire all the time.
 *
 *   pnpm --filter @arena/game-server measure:guns [seconds per run]
 *
 * The real room runs behind the production transport in this process, and the 8 clients
 * in another one, so the CPU time is the server's alone. Bytes are the WebSocket
 * messages a client receives, without the 2 to 4 bytes of frame header each and TLS.
 * Everybody fires away from the others, so that all 8 stay alive and keep firing: this is the worst case, not a usual match.
 */
import { fork } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Server } from "@colyseus/core";
import { ColyseusSDK } from "@colyseus/sdk";
import { ACTION_FIRE } from "@pragyan0000/arena-game-core";
import { BULLET_END_MESSAGE, BULLET_START_MESSAGE, INPUT_MESSAGE, PING_MESSAGE, PONG_MESSAGE, arenaJoinOptions, type InputMsg, type Weapon } from "@pragyan0000/arena-protocol";
import { tokenFor, useTestAccess } from "../__tests__/access-helpers.js";
import { createTransport } from "../src/app.js";
import { createLogger, setRootLogger } from "../src/logger.js";
import { ArenaMatchRoom } from "../src/rooms/ArenaMatchRoom.js";

const PORT = 2599;
const PLAYERS = 8;
interface Run {
  readonly name: string;
  readonly weapon: Weapon;
  readonly fire: boolean;
}
const RUNS: readonly Run[] = [
  { name: "8 lasers, nobody fires", weapon: "laser", fire: false },
  { name: "8 lasers", weapon: "laser", fire: true },
  { name: "8 SMGs, nobody fires", weapon: "smg", fire: false },
  { name: "8 SMGs", weapon: "smg", fire: true },
  { name: "8 shotguns", weapon: "shotgun", fire: true },
];
interface Received {
  bytes: number;
  messages: number;
  starts: number;
  ends: number;
}

/** A room without a match, whose players can join and act at any time. */
class RangeRoom extends ArenaMatchRoom {
  static readonly tickMs: number[] = [];
  override onCreate(options: unknown): void {
    void super.onCreate(options);
    this.lifecycle.enter("playing", 0);
  }
  protected override get acceptsPlayers(): boolean {
    return true;
  }
  protected override tick(): void {
    const from = performance.now();
    super.tick();
    RangeRoom.tickMs.push(performance.now() - from);
  }
}

const seen = (room: { state: unknown }) => [...((room.state as { players: Map<string, { alive: boolean }> }).players).values()];

/** The 8 clients. They keep to their own place in the arena and fire away from the centre, where nobody is. */
async function clients({ weapon, fire }: Run, tokens: string[], seconds: number): Promise<Received> {
  const received: Received = { bytes: 0, messages: 0, starts: 0, ends: 0 };
  let counting = false;
  const rooms: Array<Awaited<ReturnType<ColyseusSDK["joinOrCreate"]>>> = [];
  const join = async (token: string) => {
    const sdk = new ColyseusSDK(`ws://127.0.0.1:${PORT}`);
    sdk.auth.token = token;
    const room = await sdk.joinOrCreate("range", arenaJoinOptions("e2e-range", weapon));
    room.onMessage(PING_MESSAGE, ({ id }: { id: number }) => room.send(PONG_MESSAGE, { id }));
    room.onMessage(BULLET_START_MESSAGE, (list: unknown[]) => void (counting && (received.starts += list.length)));
    room.onMessage(BULLET_END_MESSAGE, (list: unknown[]) => void (counting && (received.ends += list.length)));
    const { ws } = (room.connection as unknown as { transport: { ws: WebSocket } }).transport;
    ws.addEventListener("message", ({ data }: { data: ArrayBuffer | Uint8Array }) => {
      if (!counting) return;
      received.bytes += data.byteLength;
      received.messages++;
    });
    rooms.push(room);
  };
  await join(tokens[0]!); // makes the room
  await Promise.all(tokens.slice(1).map(join));
  let seq = 0;
  const started = performance.now();
  const timer = setInterval(() => {
    for (; seq < ((performance.now() - started) * 30) / 1000; seq++) {
      for (const [i, room] of rooms.entries()) {
        const me = (room.state as { players?: Map<string, { x: number; y: number }> }).players?.get(room.sessionId);
        if (!me) continue;
        // Its place is on an oval, and it runs up and down there.
        const angle = (i / PLAYERS) * 2 * Math.PI;
        const [px, py] = [800 + 600 * Math.cos(angle), 450 + 300 * Math.sin(angle)];
        const toward = (d: number) => (Math.abs(d) < 12 ? 0 : d > 0 ? 1 : -1);
        const there = Math.hypot(px - me.x, py - me.y) < 90;
        const move: InputMsg["move"] = there ? { x: 0, y: seq % 10 < 5 ? 1 : -1 } : { x: toward(px - me.x), y: toward(py - me.y) };
        const wobble = 0.2 * Math.sin(seq / 7);
        room.send(INPUT_MESSAGE, { seq: seq + 1, move, aim: Math.max(-Math.PI, Math.min(Math.PI, Math.atan2(me.y - 450, me.x - 800) + wobble)), actions: fire && there ? ACTION_FIRE : 0, viewTick: 0 } satisfies InputMsg);
      }
    }
  }, 5);
  await sleep(3_000); // everybody gets to their place
  process.send!("counting");
  counting = true;
  await sleep(seconds * 1000);
  counting = false;
  process.send!("done");
  const left = new Set(rooms.map((room) => room.roomId)).size === 1 ? seen(rooms[0]!) : [];
  if (left.length !== PLAYERS || !left.every((p) => p.alive)) throw new Error(`only ${left.filter((p) => p.alive).length} of ${PLAYERS} players were still playing in one room`);
  clearInterval(timer);
  await Promise.race([Promise.all(rooms.map((room) => room.leave())), sleep(1_000)]);
  return received;
}

async function serve(seconds: number): Promise<void> {
  setRootLogger(createLogger({ level: "silent" }));
  useTestAccess();
  const server = new Server({ greet: false, transport: createTransport() });
  server.define("range", RangeRoom);
  await server.listen(PORT);
  const rows: Record<string, object> = {};
  const child = fork(fileURLToPath(import.meta.url), ["clients"], { stdio: "inherit" });
  for (const run of RUNS) {
    const tokens = await Promise.all(Array.from({ length: PLAYERS }, () => tokenFor()));
    let cpu = process.cpuUsage();
    let ticks: number[] = [];
    const result = await new Promise<Received>((resolve, reject) => {
      child.on("exit", (code) => reject(new Error(`the clients stopped with ${code}`)));
      child.on("message", (message: "counting" | "done" | Received) => {
        if (message === "counting") {
          cpu = process.cpuUsage();
          RangeRoom.tickMs.length = 0;
        } else if (message === "done") {
          cpu = process.cpuUsage(cpu);
          ticks = [...RangeRoom.tickMs].sort((a, b) => a - b);
        } else resolve(message);
      });
      child.send({ run, tokens, seconds });
    });
    child.removeAllListeners();
    await sleep(500); // the last room closes
    const each = PLAYERS * seconds;
    rows[run.name] = {
      "bytes/s per player": Math.round(result.bytes / each),
      "messages/s per player": Number((result.messages / each).toFixed(1)),
      "bullets/s in the room": Number((result.starts / each).toFixed(1)),
      "ends/s": Number((result.ends / each).toFixed(1)),
      "tick p50 ms": Number(ticks[Math.floor(ticks.length / 2)]!.toFixed(3)),
      "tick p95 ms": Number(ticks[Math.floor(ticks.length * 0.95)]!.toFixed(3)),
      "server CPU": `${(((cpu.user + cpu.system) / 1e6 / seconds) * 100).toFixed(1)} %`,
    };
  }
  child.kill();
  console.table(rows);
  process.exit(0);
}

if (process.argv[2] === "clients") {
  process.on("message", ({ run, tokens, seconds }: { run: Run; tokens: string[]; seconds: number }) => {
    clients(run, tokens, seconds).then((received) => process.send!(received), (error: unknown) => (console.error(error), process.exit(1)));
  });
} else await serve(Number(process.argv[2] ?? 5));
