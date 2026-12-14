/**
 * Container-based database test harness (S0-T06, SRS §12).
 * Starts throwaway Postgres and Redis containers with Testcontainers, so DB
 * tests never touch the developer's compose stack. Requires a Docker daemon.
 */
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool, ping } from "../src/index.js";

// Same pinned images as infra/docker-compose.yml.
const POSTGRES_IMAGE = "postgres:17.7-alpine";
const REDIS_IMAGE = "redis:7.4.7-alpine";

let pg: StartedPostgreSqlContainer;
let redis: StartedRedisContainer;

beforeAll(async () => {
  [pg, redis] = await Promise.all([
    new PostgreSqlContainer(POSTGRES_IMAGE).start(),
    new RedisContainer(REDIS_IMAGE).start(),
  ]);
}, 180_000);

afterAll(async () => {
  await Promise.all([pg?.stop(), redis?.stop()]);
});

describe("database harness (placeholder)", () => {
  it("connects to a containerised Postgres", async () => {
    const pool = createPool(pg.getConnectionUri());
    try {
      expect(await ping(pool)).toBe(true);
    } finally {
      await pool.end();
    }
  });

  it("connects to a containerised Redis", async () => {
    const client = new Redis(redis.getConnectionUrl());
    try {
      expect(await client.ping()).toBe("PONG");
    } finally {
      client.disconnect();
    }
  });
});
