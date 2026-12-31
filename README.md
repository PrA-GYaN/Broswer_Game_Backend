# Project Arena: backend

The server side of Project Arena, a real-time multiplayer browser arena game: the Colyseus game server on Render, the shared game rules and message formats, bots, data and operations. The design is in the SRS (v2).

The website and browser game client live in the frontend repository, [Broswer_Game_Frontend](https://github.com/PrA-GYaN/Broswer_Game_Frontend).

**Status:** Sprint 10 (maps and instant shots in 3D): `fps`, the default mode, is a first-person match with four guns on one of two maps, the small Arena or the large Citadel with doors to close. Shots hit at once and reach across the map, with damage by distance and body part. Bots find their way through both maps. Classic stays, with a laser, pistol, SMG, shotgun or sniper rifle. Finished matches are recorded, humans have ratings, accounts have leaderboards, profiles and a match history, and guests keep their results when they sign in. A lone player gets a full match with bots, joining needs a game token from a guest or Google/GitHub session, and private rooms open with a code. Underneath: 3-minute matches with a shrinking safe zone, pickups and scores, combat with lag compensation, input credits, message limits and reconnection.

> **Hosting note:** the game server was originally planned for Fly.io. It is hosted on Render's free plan until real users arrive, and then moves to Fly.io. Until then, production runs a single instance and deploys can cut a running match short (see Deployment).

## Local development

Prerequisites: Node 26 (`.nvmrc`), pnpm ≥ 8 (the repo pins pnpm 12 via `packageManager`), and Docker with Compose v2.

```bash
pnpm install                                            # 1. dependencies
cp .env.example .env                                    # 2. local env (defaults match docker compose)
pnpm keys:new                                           # 3. prints secrets: put them in .env in place of the empty lines
docker compose -f infra/docker-compose.yml up -d --wait # 4. Postgres + Redis, waits until healthy
pnpm db:migrate                                         # 5. database schema
pnpm dev                                                # 6. game server on :2567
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
| `pnpm test` | Unit tests (includes the determinism test; `game-core` also checks 100 % coverage of movement, collisions, combat and the match rules) |
| `pnpm test:integration` | Colyseus room tests (`@colyseus/testing`): tick and patch rates, server authority, version check, matchmaking, room lifecycle, logs, Sentry |
| `pnpm balance --matches 1000` | Wins per weapon in matches between bots, with `--mode fps` for 3D also per spawn point, on every map or the one of `--map citadel-01`. Fails if one wins more than 1.5 times its fair share |
| `pnpm --filter @arena/game-server measure:guns` | Bytes per player and server CPU with 8 SMGs firing |
| `pnpm test:determinism` | Determinism test only |
| `pnpm test:db` | Migrations and the whole server with a real Postgres and Redis (Testcontainers, needs Docker; or set `TEST_DATABASE_URL` and `TEST_REDIS_URL` to throwaway servers) |
| `pnpm db:migrate` | Apply the pending migrations to `DATABASE_URL` |
| `pnpm --filter @arena/db db:generate` | Write a new migration after a change to `packages/db/src/schema.ts` |
| `pnpm keys:new [key id]` | Print a new session secret and game token key pair |
| `pnpm admin ban\|unban\|kick` | Keep out or remove a player (see Moderation) |
| `pnpm admin lb:rebuild` | Recreate the leaderboards from the database (see Results and read APIs) |
| `pnpm e2e` | End-to-end tests against the running stack (Docker Compose services plus the game server on :2567) |
| `pnpm build` | Build everything |
| `pnpm audit` | Audit production dependencies |
| `pnpm check:structure` | Check the repository layout (SRS §6, backend part) |
| `pnpm check:render-config` | Validate the game-server service in `render.yaml` |
| `pnpm check:services` | Check that the production Postgres and Redis in `.env.production` answer (connect, pub/sub) |

## Arena room

- **Joining:** set `client.auth.token` to a game token (see Players and access), then `client.joinOrCreate("arena", arenaJoinOptions(CORE_MODE))` with `@pragyan0000/arena-protocol`. Rooms are grouped by `mode` (`filterBy(["mode"])`), with at most 8 players each. Classic's mode is `ffa`; the 3D mode is below.
- **Version check:** the join options carry `protocolVersion`. A client built against another `PROTOCOL_VERSION` is refused with code `426` and a message asking the player to refresh; no room is created or joined.
- **Authority:** the room runs `game-core`'s `step` once per 33.3 ms tick (30 Hz) and sends the `ArenaState` schema at 20 Hz; `serverTick` changes every tick, so every patch carries it. Clients only send `input` messages (`InputMsg`, a strict Zod schema). An invalid message disconnects the client, and no message can set a position. Inputs that arrive faster than the tick rate wait in a queue of 10 and are applied one per tick, in `seq` order.
- **Combat:** `game-core` judges FIRE, DASH, SHIELD and RELOAD (alive, fire rate, cooldowns) and the server applies all damage. A laser shot is tested against where the targets were at the shooter's `viewTick`, at most `min(300 ms, smoothed RTT + INTERP_DELAY + 2 ticks)` ago. The provisional balance values are in `packages/game-core/src/constants.ts`.
- **Weapons:** `arenaJoinOptions(mode, weapon)`, and the same last argument for private rooms: `laser` (default), `pistol`, `smg`, `shotgun` or `sniper`, kept until the match ends. Guns fire bullets that take time to arrive and can be dodged; they have ammo, recoil and a reload (`Action.RELOAD`), and no shield. Clients get a `bullet_start` and a `bullet_end` message per bullet and draw the flight in between with `game-core`'s `bulletDistance`. After a reconnect, drop all drawn bullets: the ones in flight are sent again.
- **Match:** a room plays one match and is then disposed: `waiting` (up to 10 s; 5 s for a lone player) → `filling` (bots are added) → `countdown` (5 s; 3 s for a lone player; then the room locks) → `playing` (3 minutes, or until one player is left) → `ended` (results for 10 s). Players can only move and act while `playing`. `ArenaState` carries the phase, the safe zone, the pickups and everyone's score and placement. Each match has a UUIDv7 id, and ends with a `match_summary` message: placement, score, eliminations, deaths, damage dealt and the bot label of every participant. The rules are in `packages/game-core/src/match.ts`, and their numbers are provisional.
- **Bots:** they fill a room up to 6 participants, and one makes room for each human who joins before the countdown ends; with 6 to 8 humans there are none. They have no connection: `packages/bot-brain` turns the game state into an `InputMsg` per tick, which takes the same way as a human's (schema, queue, credits, rules). They move as a person can: they turn by at most 23° a tick, their aim drifts instead of jumping, and they keep a target and a direction for a while (`motion.ts`). Names start with `[BOT]`. Five bots have all five weapons. `BOT_DIFFICULTY` is `easy`, `normal` or `hard`.
- **3D mode:** `client.joinOrCreate(ARENA_3D_ROOM, arenaJoinOptions(FPS_MODE, "smg"))`, where `DEFAULT_MODE` is `FPS_MODE` and `roomsOf(mode)` names the rooms of a mode. It has its own input (`Input3dMsg`: move on the ground, yaw, pitch, `viewTick`; `Action3d`: FIRE, RELOAD, JUMP, USE for doors, SCOPE for the sniper) and its own state (`Arena3dState`). A shot hits in the tick it is fired, judged against where the shooter saw the others and the doors, by the laser's limits; a `shots` message says where each pellet ended and what it hit. There is no laser, dash or shield. Public rooms draw a map at random, and the host of a private room can pick one: `privateHostOptions(bots, FPS_MODE, weapon, "citadel-01")`. `state.mapId` names it, and `map3dById` has it. The way of a match, private rooms, reconnection, the summary and the results are the same as in Classic, and ratings and leaderboards are kept per mode. The rules and the maps are in `packages/game-core/src/world3d`.
- **Private rooms:** `client.create("arena-private", privateHostOptions(bots))` makes one, and `state.roomCode` is its code (6 characters, 2 hours). Others ask `GET /api/rooms/<code>` for the room id and its mode, and call `client.joinById(roomId, privateJoinOptions(code))`. The share link is the website plus `roomSharePath(code)`. Without bots, a match needs a second human: `phaseEndsAt` is 0 until then.
- **Determinism:** `game-core` is pure. ESLint (`@arena/config/eslint/game-core`) fails on `Math.random`, `Date`, `performance`, Node modules and globals, DOM globals and dynamic `import()` in `packages/game-core/src`, and its build has no Node or DOM types. `pnpm test:determinism` replays a scripted match and compares its state hash with one recorded from earlier runs.
- **Logs:** one JSON line per event (Pino), tagged with `service` and `release` (the git SHA). Room lines carry `roomId` and `matchId`, player lines `sessionId` and `userId`; `matchId` is `null` until the match starts, and `userId` comes from the game token. Tokens, cookies and secrets are removed from every line and from Sentry events. Set `LOG_LEVEL` to change the level (default `info`).

## Players and access

| Step | Request |
|---|---|
| 1. A session: guest | `POST /api/auth/sign-in/anonymous`. The `set-auth-token` response header is the session token; send it as `Authorization: Bearer` from then on |
| or Google / GitHub | `POST /api/auth/sign-in/social` `{ provider, callbackURL }` through the website's own address (it forwards `/api/*` here, so that the cookies are its own), then go to the returned `url` |
| 2. A display name, if they want another | `POST /api/auth/update-user` `{ name }`: 3 to 16 letters, digits, spaces, `_`, `-`, and no profanity |
| 3. A game token (5 minutes) | `POST /api/game-token` → `{ token, expiresAt }` |
| 4. Join | `client.auth.token = token`, then join. Error codes: `401` token, `403` banned, `404` room code, `409` started, `423` in this room already, `426` refresh, `429` too often, `503` try later |

Get a new token before each join. Coming back after a lost connection needs none. Other API errors are `{ error, message }` with the codes in `packages/protocol/src/api.ts`. Only websites in `ALLOWED_ORIGINS` may call the server from a browser. Requests are limited per address and counted in Redis; `/healthz` never is. When Redis or Postgres doesn't answer, nobody new gets in.

A guest who signs in with Google or GitHub keeps matches and ratings, and a ban too. For that, the website sends the guest's session token as `Authorization: Bearer` with `POST /api/auth/sign-in/social`; otherwise the server can't know who the guest was. Accounts get a unique `username` for the address of their profile, which `GET /api/auth/get-session` returns.

### Results and read APIs

When a match ends, or every human has left it, the server records it in one transaction with the ratings (openskill; humans only, from 2 humans on), and then updates the leaderboards in Redis (accounts only). A write that fails is repeated for up to 10 minutes; after that the full result goes to Sentry and the log.

| Request | Answer |
|---|---|
| `GET /api/leaderboard?mode=ffa&period=global&page=1&limit=20` | By rating (`global`), or by the match scores of this week, Monday to Sunday UTC (`weekly`). Without `mode` it is Classic's; the 3D mode's is `mode=fps` |
| `GET /api/users/<username>` | Ratings and stats |
| `GET /api/users/<username>/matches?cursor=&limit=20` | Matches, newest first. `nextCursor` leads to the next page |
| `GET /api/matches/<id>` | One match with all participants. Bots are labelled, and guests are "Guest" |
| `GET /api/stats` | Humans, bots and rooms on all servers, at most 10 s old. `GET /stats`: this process only, and once a 3D match has been played also how long its ticks take (`fps`) |

The shapes are in `packages/protocol/src/api.ts`. `limit` is at most 100. Everything else is refused with `400`, and an unknown username or match with `404`.

Redis holds nothing that can't be made again. If the leaderboards are lost or wrong: `pnpm admin lb:rebuild --reason "..." --by <you>` (by default **on production**, like the commands below).

Guests who are older than 30 days and have never finished a match are deleted once a day.

### Moderation

```bash
pnpm admin ban   <user id or name> --reason "aimbot" --by <you> [--hours 24]
pnpm admin unban <user id or name> --reason "appeal" --by <you>
pnpm admin kick  <user id or name> --reason "abuse"  --by <you>
```

These use `DATABASE_URL` and `REDIS_URL` from the environment or else from `.env.production`, so **by default they act on production**. A ban also removes the player from their match. Every action is recorded in `admin_audit_log`. The user id of a player is in the server's logs. A banned guest can come back as a new guest, but signing in takes the ban along.

### Releasing `protocol` and `game-core`

Bump the version in the package's `package.json` on `main`, then push a tag; `release.yml` publishes it to npm:

```bash
git tag arena-protocol-v0.10.0 && git push origin arena-protocol-v0.10.0
git tag arena-game-core-v0.10.0 && git push origin arena-game-core-v0.10.0
```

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
  2. Render dashboard → **New → Blueprint** → pick this repository, and paste the values when asked. For a service that already exists, add new `sync: false` variables by hand under **Environment**.
  3. GitHub → **Settings → Environments → production**: add the secret `PRODUCTION_DATABASE_URL`, the same value as `DATABASE_URL`. CI migrates the database with it on every push to `main`; if that fails, Render doesn't deploy. The exception is a push that changes `render.yaml`, which Render deploys at once: a server that finds migrations missing refuses to start, so that deploy fails, the old version stays, and the deploy after CI succeeds. A migration runs while the previous version still serves, so it must work with both.
  4. In the frontend's Vercel project, set `NEXT_PUBLIC_GAME_SERVER_URL` to `wss://<service>.onrender.com`.
  5. **Keep it awake:** free services sleep after 15 minutes without HTTP requests or WebSocket messages. Create a job at [cron-job.org](https://cron-job.org) (or an UptimeRobot monitor) that requests `https://<service>.onrender.com/healthz` every 5 minutes.
- **Free plan limits:** 0.1 CPU / 512 MB, and 750 instance hours per workspace per month. One always-on service uses 720–744 hours, so run no other free Render service in that workspace or all of them are suspended until the next month. Render may also restart a free service at any time, which ends running matches.
- **Single instance:** Render sends each WebSocket to a random instance, so Colyseus can't run on more than one Render instance. That's fine during development.
- **Later, Fly.io:** before real users arrive, the game server moves to Fly.io as originally planned. Fly can route a WebSocket to the machine that holds the room (`fly-replay`, already in `apps/game-server/src/fly-routing.ts`) and gives old machines up to 300 s to finish their matches. The Fly config removed in commit `8d94f67` is restored from git history for that move.

## Main versions

Node 26.15 · pnpm 12.29 · Turborepo 2.11 · TypeScript 6.0 · Colyseus 0.18 · Zod 4.6 · Pino 10.4 · Vitest 5.1 · Testcontainers 12.2 · PostgreSQL 17.7 · Redis 7.4
