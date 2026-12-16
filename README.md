# Project Arena: backend

The server side of Project Arena, a real-time multiplayer browser arena game: the Colyseus game server on Render, the shared game rules and message formats, bots, data and operations. The design is in the SRS (v2).

The website and browser game client live in the frontend repository, [Broswer_Game_Frontend](https://github.com/PrA-GYaN/Broswer_Game_Frontend).

**Status:** Sprint 0 (M0): foundations and the hosting spike.

> **Hosting note:** the game server was originally planned for Fly.io. It is hosted on Render's free plan until real users arrive, and then moves to Fly.io. Until then, production runs a single instance and deploys can cut a running match short (see Deployment).

## Local development (5 commands, NFR-07)

Prerequisites: Node 26 (`.nvmrc`), pnpm ≥ 8 (the repo pins pnpm 12 via `packageManager`), and Docker with Compose v2.

```bash
pnpm install                                            # 1. dependencies
cp .env.example .env                                    # 2. local env (defaults match docker compose)
docker compose -f infra/docker-compose.yml up -d --wait # 3. Postgres + Redis, waits until healthy
pnpm db:migrate                                         # 4. migrations (placeholder until Sprint 5)
pnpm dev                                                # 5. game server on :2567
```

- The game server health check is at http://localhost:2567/healthz. To see the website, run the frontend repository against it.
- Load test (placeholder until Sprint 7): `pnpm load --processes 2 --bots 200`.
- To stop the services: `docker compose -f infra/docker-compose.yml down`. Add `-v` to delete their data too.

If a required variable is missing, the server exits and names it:

```
[game-server] Invalid environment configuration:
  - REDIS_URL: is required but not set
```

## Commands

| Command | What it does |
|---|---|
| `pnpm lint` / `pnpm type-check` | ESLint and `tsc` across every package |
| `pnpm test` | Unit tests (includes the determinism test) |
| `pnpm test:integration` | Colyseus room tests (`@colyseus/testing`) |
| `pnpm test:determinism` | Determinism test only |
| `pnpm test:db` | Database harness with Testcontainers (needs Docker) |
| `pnpm e2e` | End-to-end tests against the running stack (Docker Compose services plus the game server on :2567) |
| `pnpm build` | Build everything |
| `pnpm audit` | Audit production dependencies |
| `pnpm check:structure` | Check the repository layout (SRS §6, backend part) |
| `pnpm check:render-config` | Validate the game-server service in `render.yaml` |
| `pnpm check:services` | Check that the production Postgres and Redis in `.env.production` answer (connect, pub/sub) |

## Repository layout (SRS §6, backend part)

```
apps/        game-server (Colyseus) · bots (load-test clients)
packages/    game-core · bot-brain · protocol · db · config
infra/       docker-compose.yml · grafana/
.github/     workflows/ci.yml (PR pipeline)
render.yaml  game-server hosting (Render Blueprint)
```

## Deployment

- **Website:** deployed to Vercel from the frontend repository.
- **Game server:** a free Render web service defined in `render.yaml` (Docker, region `singapore`). Render deploys `main` only after every CI check passes. On the free plan the old instance is stopped about 90 s after the new one goes live (60 s, then a fixed 30 s shutdown delay), so a match running during a deploy can be cut short.
  1. Put the production `DATABASE_URL` (Supabase session pooler, port 5432) and `REDIS_URL` (`rediss://`) in `.env.production` and run `pnpm check:services`.
  2. Render dashboard → **New → Blueprint** → pick this repository, and paste the two values when asked.
  3. In the frontend's Vercel project, set `NEXT_PUBLIC_GAME_SERVER_URL` to `wss://<service>.onrender.com`.
  4. **Keep it awake:** free services sleep after 15 minutes without HTTP requests or WebSocket messages. Create a job at [cron-job.org](https://cron-job.org) (or an UptimeRobot monitor) that requests `https://<service>.onrender.com/healthz` every 5 minutes.
- **Free plan limits:** 0.1 CPU / 512 MB, and 750 instance hours per workspace per month. One always-on service uses 720–744 hours, so run no other free Render service in that workspace or all of them are suspended until the next month. Render may also restart a free service at any time, which ends running matches.
- **Single instance:** Render sends each WebSocket to a random instance, so Colyseus can't run on more than one Render instance. That's fine during development.
- **Later, Fly.io:** before real users arrive, the game server moves to Fly.io as originally planned. Fly can route a WebSocket to the machine that holds the room (`fly-replay`, already in `apps/game-server/src/fly-routing.ts`) and gives old machines up to 300 s to finish their matches. The Fly config removed in commit `8d94f67` is restored from git history for that move.

## Main versions

Node 26.15 · pnpm 12.29 · Turborepo 2.11 · TypeScript 6.0 · Colyseus 0.18 · Zod 4.6 · Vitest 5.1 · Testcontainers 12.2 · PostgreSQL 17.7 · Redis 7.4
