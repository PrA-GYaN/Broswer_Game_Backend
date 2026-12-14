# Project Arena

A real-time multiplayer browser arena game: a Next.js web app on Vercel and Colyseus game servers on Fly.io. The design is in the SRS (v2).

**Status:** Sprint 0 (M0): foundations and the Fly.io hosting spike.

## Local development (5 commands, NFR-07)

Prerequisites: Node 26 (`.nvmrc`), pnpm ≥ 8 (the repo pins pnpm 12 via `packageManager`), and Docker with Compose v2.

```bash
pnpm install                                            # 1. dependencies
cp .env.example .env                                    # 2. local env (defaults match docker compose)
docker compose -f infra/docker-compose.yml up -d --wait # 3. Postgres + Redis, waits until healthy
pnpm db:migrate                                         # 4. migrations (placeholder until Sprint 5)
pnpm dev                                                # 5. web on :3000, game server on :2567
```

- Open http://localhost:3000. The game server health check is at http://localhost:2567/healthz.
- To run one app at a time: `pnpm dev:web` or `pnpm dev:game`.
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
| `pnpm e2e` | Playwright against the running stack (`E2E_START_SERVERS=1` starts both apps) |
| `pnpm build` | Build everything |
| `pnpm audit` | Audit production dependencies |
| `pnpm check:structure` | Check the repository layout against SRS §6 |
| `pnpm check:fly-config` | Validate `infra/fly.game-server.toml` |

## Repository layout (SRS §6)

```
apps/        web (Next.js) · game-server (Colyseus) · bots (load-test clients)
packages/    game-core · bot-brain · game-client · protocol · db · config
infra/       docker-compose.yml · fly.game-server.toml · grafana/
.github/     workflows/ci.yml (PR pipeline) · workflows/deploy-game-server.yml
```

## Deployment

- **Web:** Vercel Git integration with root directory `apps/web`. Every PR gets a preview, and `main` deploys to production.
- **Game server:** `fly deploy` from `.github/workflows/deploy-game-server.yml` after CI passes on `main`. One region (`syd`), HTTPS/WSS only, bluegreen deploys, `kill_timeout = 240`.

## Main versions

Node 26.15 · pnpm 12.29 · Turborepo 2.11 · TypeScript 6.0 · Next.js 16.5 · React 19.3 · Colyseus 0.18 · Zod 4.6 · Vitest 5.1 · Playwright 1.66 · Testcontainers 12.2 · PostgreSQL 17.7 · Redis 7.4
