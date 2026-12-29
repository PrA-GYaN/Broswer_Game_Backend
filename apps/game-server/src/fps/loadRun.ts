/**
 * The CPU check of the 3D mode (S8-T02): 8 scripted players run, jump, collide and shoot
 * on the 3D map for the length of a match, on the server that will have to carry it. Only
 * FPS_BOT_MATCH=on starts it, and no client can reach it: it is not a room.
 *
 * The bullets are more than a match can have: nobody dies or reloads, and everybody fires
 * an SMG and a shotgun at once without a pause. Not part of it, because they don't exist
 * yet: the bots' decisions, the zone, pickups and scores, and the room's state.
 */
import {
  ACTION_JUMP,
  ARENA_3D,
  EYE_HEIGHT,
  GUNS_3D,
  MATCH_TICKS,
  TICK_MS,
  advanceBullets3d,
  createWorld3d,
  fireGun3d,
  hasFallenOut,
  moveBody,
  nextRandom,
  separateBodies,
  spawnBody,
  type Body,
  type Bullet3d,
  type GunId,
  type PlayerInput3d,
  type RngState,
} from "@pragyan0000/arena-game-core";
import type { Logger } from "../logger.js";
import { TickTimes, type TickTimeSummary } from "../stats/tickTimes.js";

const PLAYERS = 8;
/** The two guns with the most bullets in the air. */
const WEAPONS: readonly GunId[] = ["smg", "shotgun"];
/** After the start, so that starting up is not measured, and neither are the health checks of a deploy. */
export const START_DELAY_MS = 30_000;
/** Missed ticks that are made up for at once. After a longer stall the rest is lost, which ticksPerSecond then shows. */
const MAX_CATCH_UP = 10;
const HOLD_TICKS = 20;

/** The 8 players and their bullets, tick by tick. The same seed always gives the same run. */
export class LoadSimulation {
  readonly #world = createWorld3d(ARENA_3D);
  #script: RngState;
  #spread: RngState;
  #nextBulletId = 1;
  #tick = 0;
  readonly #held = new Map<string, PlayerInput3d>();
  bodies: readonly Body[] = Array.from({ length: PLAYERS }, (_, i) => spawnBody(this.#world, `p${i}`, i));
  bullets: readonly Bullet3d[] = [];
  readonly counts = { fired: 0, playersHit: 0, wallsHit: 0, falls: 0, mostBullets: 0 };

  constructor(seed: number) {
    this.#script = { seed };
    this.#spread = { seed: seed + 1 };
  }

  step(): void {
    const before = this.bodies;
    const moved = before.map((body, i) => {
      if ((this.#tick + i) % HOLD_TICKS === 0 || !this.#held.has(body.id)) this.#held.set(body.id, this.#nextInput(body));
      if (!hasFallenOut(this.#world, body)) return moveBody(this.#world, body, this.#held.get(body.id)!);
      this.counts.falls++;
      return spawnBody(this.#world, body.id, i);
    });
    this.bodies = separateBodies(this.#world, moved);

    const { flying, ended } = advanceBullets3d(this.#world, this.bullets, this.bodies, before);
    for (const { reason } of ended) {
      if (reason === "hit") this.counts.playersHit++;
      if (reason === "wall") this.counts.wallsHit++;
    }
    for (const [i, body] of this.bodies.entries()) {
      for (const weapon of WEAPONS) {
        if ((this.#tick + i) % GUNS_3D[weapon].fireIntervalTicks !== 0) continue;
        const shot = fireGun3d(body, weapon, 0, this.#spread, this.#nextBulletId);
        this.#spread = shot.rng;
        this.#nextBulletId += shot.fired.length;
        this.counts.fired += shot.fired.length;
        flying.push(...shot.fired);
      }
    }
    this.bullets = flying;
    this.counts.mostBullets = Math.max(this.counts.mostBullets, flying.length);
    this.#tick++;
  }

  /** Somewhere near another player, looking at them, and often jumping. */
  #nextInput(body: Body): PlayerInput3d {
    const other = this.bodies[Math.floor(this.#draw() * this.bodies.length)]!;
    const yaw = Math.atan2(other.z - body.z, other.x - body.x);
    const heading = yaw + (this.#draw() * 2 - 1) * 2;
    const distance = Math.max(1, Math.hypot(other.x - body.x, other.z - body.z));
    return {
      move: { x: Math.cos(heading), z: Math.sin(heading) },
      yaw,
      pitch: Math.atan2(other.y - body.y - EYE_HEIGHT / 2, distance),
      actions: this.#draw() < 0.4 ? ACTION_JUMP : 0,
    };
  }

  #draw(): number {
    const [value, next] = nextRandom(this.#script);
    this.#script = next;
    return value;
  }
}

/** What /stats shows about the run, under `fps`. */
export interface LoadRunReport extends TickTimeSummary {
  readonly status: "waiting" | "running" | "finished" | "stopped";
  readonly map: string;
  readonly players: number;
  /** Of a finished run. */
  readonly ofTicks: number;
  /** 30 if the server keeps up. */
  readonly ticksPerSecond: number;
  readonly bullets: LoadSimulation["counts"];
}

export class LoadRun {
  readonly #sim = new LoadSimulation(1);
  readonly #times = new TickTimes();
  #status: LoadRunReport["status"] = "waiting";
  #timer: NodeJS.Timeout | undefined;
  #startedAt = 0;
  /** Up to where the time has been turned into ticks. */
  #simulatedTo = 0;
  #ticks = 0;
  #lastTickAt = 0;

  constructor(
    private readonly log: Logger,
    private readonly ofTicks = MATCH_TICKS,
  ) {}

  start(delayMs = START_DELAY_MS): void {
    this.#timer = setTimeout(() => {
      this.#status = "running";
      this.#startedAt = this.#simulatedTo = performance.now();
      this.log.info({ component: "fps", ofTicks: this.ofTicks }, "3D load run started");
      this.#timer = setInterval(() => this.#catchUp(), TICK_MS);
    }, delayMs);
  }

  stop(): void {
    if (this.#status === "waiting" || this.#status === "running") this.#end("stopped");
  }

  report(): LoadRunReport {
    const seconds = (this.#lastTickAt - this.#startedAt) / 1000;
    return {
      status: this.#status,
      map: ARENA_3D.id,
      players: PLAYERS,
      ofTicks: this.ofTicks,
      ticksPerSecond: seconds > 0 ? Math.round((this.#ticks / seconds) * 100) / 100 : 0,
      ...this.#times.summary(),
      bullets: { ...this.#sim.counts },
    };
  }

  /** As in the rooms (Colyseus' setFixedTimestep): each firing of the timer runs as many whole ticks as are due. */
  #catchUp(): void {
    const now = performance.now();
    this.#simulatedTo = Math.max(this.#simulatedTo, now - MAX_CATCH_UP * TICK_MS);
    for (; this.#simulatedTo + TICK_MS <= now && this.#ticks < this.ofTicks; this.#simulatedTo += TICK_MS) {
      this.#times.measure(() => this.#sim.step());
      this.#ticks++;
    }
    this.#lastTickAt = performance.now();
    if (this.#ticks >= this.ofTicks) this.#end("finished");
  }

  #end(status: "finished" | "stopped"): void {
    clearTimeout(this.#timer);
    this.#status = status;
    this.log.info({ component: "fps", ...this.report() }, "3D load run ended");
  }
}
