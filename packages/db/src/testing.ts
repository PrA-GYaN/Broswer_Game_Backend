/**
 * Throwaway Postgres and Redis for tests (S0-T06, SRS §12). Only tests import this
 * ("@arena/db/testing"): Testcontainers is a dev dependency.
 *
 * With TEST_DATABASE_URL and TEST_REDIS_URL set, it uses those servers instead of
 * Docker. Every call then makes a database of its own on that server and drops it
 * at the end, so never point it at a server that matters.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";

// Same pinned images as infra/docker-compose.yml.
const POSTGRES_IMAGE = "postgres:17.7-alpine";
const REDIS_IMAGE = "redis:7.4.7-alpine";

export interface TestService {
  readonly url: string;
  stop(): Promise<void>;
}

/** An empty database, without the schema: call runMigrations for that. */
export async function startTestPostgres(): Promise<TestService> {
  const server = process.env.TEST_DATABASE_URL;
  if (!server) {
    const { PostgreSqlContainer } = await import("@testcontainers/postgresql");
    const container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
    return { url: container.getConnectionUri(), stop: async () => void (await container.stop()) };
  }
  const name = `arena_test_${randomBytes(6).toString("hex")}`;
  await admin(server, `CREATE DATABASE ${name}`);
  const url = new URL(server);
  url.pathname = `/${name}`;
  return { url: url.href, stop: () => admin(server, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) };
}

export async function startTestRedis(): Promise<TestService> {
  const server = process.env.TEST_REDIS_URL;
  if (server) return { url: server, stop: async () => {} };
  const { RedisContainer } = await import("@testcontainers/redis");
  const container = await new RedisContainer(REDIS_IMAGE).start();
  return { url: container.getConnectionUrl(), stop: async () => void (await container.stop()) };
}

async function admin(url: string, statement: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(statement);
  } finally {
    await client.end();
  }
}
