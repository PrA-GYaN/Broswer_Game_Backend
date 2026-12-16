/**
 * Spike Q1/Q2 CLI harness (S0-T12, S0-T13). Runs against a deployed app.
 *
 *   pnpm --filter @arena/game-server spike:routing wss://arena-game-server.fly.dev 50
 *   pnpm --filter @arena/game-server spike:hold   wss://arena-game-server.fly.dev 300
 *
 * routing: creates N rooms and checks every WebSocket reached the machine that
 *          owns the room (a wrong machine rejects the seat reservation).
 * hold:    keeps one room open and pings it every second for S seconds, printing
 *          the serving machine. Run it during `fly deploy` to observe whether an
 *          existing connection survives (Q2) and how long the old machine drains (Q3).
 */
import { Client } from "@colyseus/sdk";
import { HELLO_ROOM } from "@pragyan0000/arena-protocol";

type Reply = { reply: string; machineId: string | null; region: string | null };

const [, , mode, url, arg] = process.argv;
if (!url || (mode !== "routing" && mode !== "hold")) {
  console.error("usage: ws-routing.ts <routing|hold> <wss://host> [count|seconds]");
  process.exit(2);
}
const client = new Client(url);

async function hello(room: Awaited<ReturnType<Client["create"]>>): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("no reply within 5s")), 5000);
    room.onMessage("hello", (m: Reply) => {
      clearTimeout(t);
      resolve(m);
    });
    room.send("hello", { greeting: "spike" });
  });
}

if (mode === "routing") {
  const n = Number(arg ?? 40);
  const perMachine: Record<string, number> = {};
  const errors: string[] = [];
  const rooms = [];
  for (let i = 0; i < n; i++) {
    try {
      const room = await client.create(HELLO_ROOM);
      const r = await hello(room);
      perMachine[r.machineId ?? "unknown"] = (perMachine[r.machineId ?? "unknown"] ?? 0) + 1;
      rooms.push(room);
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  await Promise.all(rooms.map((r) => r.leave().catch(() => undefined)));
  console.log(JSON.stringify({ at: new Date().toISOString(), url, joins: n, ok: n - errors.length, failed: errors.length, roomsPerMachine: perMachine, errors: errors.slice(0, 10) }, null, 2));
  process.exit(errors.length ? 1 : 0);
} else {
  const seconds = Number(arg ?? 300);
  const room = await client.create(HELLO_ROOM);
  const started = Date.now();
  let closed: number | undefined;
  room.onLeave((code) => {
    closed = code;
    console.log(`${new Date().toISOString()} connection closed (code ${code}) after ${((Date.now() - started) / 1000).toFixed(1)}s`);
  });
  while (Date.now() - started < seconds * 1000 && closed === undefined) {
    try {
      const r = await hello(room);
      console.log(`${new Date().toISOString()} ok machine=${r.machineId} region=${r.region}`);
    } catch (e) {
      console.log(`${new Date().toISOString()} error ${(e as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  if (closed === undefined) await room.leave();
  process.exit(0);
}
