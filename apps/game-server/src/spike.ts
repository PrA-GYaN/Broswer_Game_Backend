/**
 * Spike Q1 browser harness (S0-T12): GET /spike/routing opens a page that runs
 * N real Colyseus joins from the browser and reports which machine served each
 * room, plus any join that failed. Failed joins mean the WebSocket upgrade did
 * not reach the machine that holds the room.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Application } from "express";
import { HELLO_ROOM } from "@pragyan0000/arena-protocol";

const require = createRequire(import.meta.url);

function sdkBundle(): string | undefined {
  try {
    const pkg = require.resolve("@colyseus/sdk/package.json");
    return readFileSync(join(dirname(pkg), "dist", "colyseus.js"), "utf8");
  } catch {
    return undefined;
  }
}

const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Fly routing spike</title>
<style>body{font:14px system-ui,sans-serif;margin:16px;max-width:760px}pre{background:#f4f4f4;padding:8px;overflow:auto}</style>
</head><body>
<h1>Spike Q1: browser WebSocket to a specific machine</h1>
<p>Joins <code>${HELLO_ROOM}</code> N times from this browser. Each join's WebSocket must reach the machine that owns the room's process.</p>
<label>Joins <input id="n" type="number" value="40" min="1" max="500"></label>
<button id="go">Run</button>
<pre id="out">idle</pre>
<script src="/spike/colyseus.js"></script>
<script>
const out = document.getElementById("out");
document.getElementById("go").onclick = async () => {
  const n = Number(document.getElementById("n").value) || 40;
  const wsUrl = location.origin.replace(/^http/, "ws");
  const client = new Colyseus.Client(wsUrl);
  const byMachine = {}; const errors = [];
  out.textContent = "running " + n + " joins against " + wsUrl + " ...";
  const rooms = [];
  for (let i = 0; i < n; i++) {
    try {
      // create (not joinOrCreate) spreads rooms across processes/machines.
      const room = await client.create("${HELLO_ROOM}");
      const reply = await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error("no reply")), 5000);
        room.onMessage("hello", (m) => { clearTimeout(t); res(m); });
        room.send("hello", { greeting: "spike" });
      });
      byMachine[reply.machineId] = (byMachine[reply.machineId] || 0) + 1;
      rooms.push(room);
    } catch (e) { errors.push(String(e && e.message || e)); }
  }
  await Promise.all(rooms.map((r) => r.leave().catch(() => {})));
  out.textContent = JSON.stringify({ at: new Date().toISOString(), userAgent: navigator.userAgent,
    joins: n, ok: n - errors.length, failed: errors.length, roomsPerMachine: byMachine, errors: errors.slice(0, 10) }, null, 2);
};
</script></body></html>`;

export function registerSpikeRoutes(app: Application): void {
  const bundle = sdkBundle();
  app.get("/spike/routing", (_req, res) => {
    if (!bundle) return res.status(404).send("SDK bundle unavailable");
    res.setHeader("cache-control", "no-store");
    res.type("html").send(page);
  });
  app.get("/spike/colyseus.js", (_req, res) => {
    if (!bundle) return res.status(404).end();
    res.type("application/javascript").send(bundle);
  });
}
