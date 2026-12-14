/**
 * db: Drizzle schema, migrations and queries (SRS §6, §9).
 * Sprint 0 skeleton: only a connection helper. The schema arrives in Sprint 5.
 */
import pg from "pg";

export function createPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({ connectionString: databaseUrl, max: 5 });
}

/** Round-trip check used by the migrate placeholder and the DB test harness. */
export async function ping(pool: pg.Pool): Promise<boolean> {
  const res = await pool.query<{ ok: number }>("SELECT 1 AS ok");
  return res.rows[0]?.ok === 1;
}
