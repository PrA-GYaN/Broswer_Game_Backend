/**
 * Local stand-in for Fly Proxy's `fly-replay` behaviour (Spike Q1 support).
 * NOT evidence about Fly itself: it only proves the app side (the
 * beforeUpgrade handler) emits correct replays and that a proxy honouring them
 * makes every cross-machine WebSocket join succeed.
 *
 *   tsx spike/fly-proxy-sim.ts <listenPort> <machineId>=<port> [<machineId>=<port> ...]
 *
 * Round-robins every request and upgrade across machines. If the backend's
 * response carries `fly-replay: instance=<id>`, the request is replayed once on
 * that machine with a `fly-replay-src` header, as Fly Proxy does.
 */
import http from "node:http";
import net from "node:net";

const [, , listenArg, ...machineArgs] = process.argv;
const machines = new Map(
  machineArgs.map((a) => {
    const [id, port] = a.split("=");
    return [id!, Number(port)] as const;
  }),
);
const ids = [...machines.keys()];
let rr = 0;
const stats = { requests: 0, upgrades: 0, replays: 0 };

function rawRequest(req: http.IncomingMessage, extra: Record<string, string>): string {
  const headers = { ...req.headers, ...extra };
  const lines = [`${req.method} ${req.url} HTTP/1.1`];
  for (const [k, v] of Object.entries(headers)) {
    for (const value of Array.isArray(v) ? v : [v]) if (value !== undefined) lines.push(`${k}: ${value}`);
  }
  return lines.join("\r\n") + "\r\n\r\n";
}

/** Connect to a machine, send the upgrade, and peek at the response head. */
function tryUpgrade(port: number, req: http.IncomingMessage, head: Buffer, extra: Record<string, string>) {
  return new Promise<{ upstream: net.Socket; first: Buffer; replayTo?: string }>((resolve, reject) => {
    const upstream = net.connect(port, "127.0.0.1", () => {
      upstream.write(rawRequest(req, extra));
      if (head.length) upstream.write(head);
    });
    upstream.once("error", reject);
    let buf = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf("\r\n\r\n");
      if (end === -1) return;
      upstream.off("data", onData);
      const headText = buf.subarray(0, end).toString("latin1");
      const m = headText.match(/^fly-replay:\s*instance=([0-9a-f]+)/im);
      resolve({ upstream, first: buf, replayTo: m?.[1] });
    };
    upstream.on("data", onData);
  });
}

const server = http.createServer((req, res) => {
  stats.requests++;
  const id = ids[rr++ % ids.length]!;
  const forward = (port: number, extra: Record<string, string>, allowReplay: boolean) => {
    const up = http.request(
      { host: "127.0.0.1", port, method: req.method, path: req.url, headers: { ...req.headers, ...extra } },
      (upRes) => {
        const replay = String(upRes.headers["fly-replay"] ?? "").match(/instance=([0-9a-f]+)/)?.[1];
        if (allowReplay && replay && machines.has(replay)) {
          stats.replays++;
          upRes.resume();
          return forward(machines.get(replay)!, { "fly-replay-src": `instance=${id}` }, false);
        }
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    up.on("error", () => res.writeHead(502).end());
    req.pipe(up);
  };
  forward(machines.get(id)!, {}, true);
});

server.on("upgrade", async (req, socket: net.Socket, head: Buffer) => {
  stats.upgrades++;
  const id = ids[rr++ % ids.length]!;
  try {
    let attempt = await tryUpgrade(machines.get(id)!, req, head, {});
    if (attempt.replayTo && machines.has(attempt.replayTo)) {
      stats.replays++;
      attempt.upstream.destroy();
      attempt = await tryUpgrade(machines.get(attempt.replayTo)!, req, head, { "fly-replay-src": `instance=${id}` });
    }
    socket.write(attempt.first);
    attempt.upstream.pipe(socket).pipe(attempt.upstream);
    const close = () => {
      socket.destroy();
      attempt.upstream.destroy();
    };
    socket.on("error", close);
    attempt.upstream.on("error", close);
  } catch {
    socket.destroy();
  }
});

process.on("SIGTERM", () => {
  console.log(JSON.stringify({ proxyStats: stats }));
  process.exit(0);
});
server.listen(Number(listenArg), () => console.log(`fly-proxy-sim on :${listenArg} -> ${machineArgs.join(", ")}`));
