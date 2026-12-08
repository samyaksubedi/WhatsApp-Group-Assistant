import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema.ts";

const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));

export function createDb(url: string, max = 10) {
  const pool = new pg.Pool({ connectionString: url, max });
  // An idle connection dropping must not crash the process; the pool opens a new one.
  pool.on("error", () => {});
  return Object.assign(drizzle(pool, { schema }), { close: () => pool.end() });
}
export type Db = ReturnType<typeof createDb>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0] | Db;

/** Applies pending migrations. Only the api calls this. */
export async function runMigrations(url: string) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("select pg_advisory_lock(710001)");
    await migrate(drizzle(client), { migrationsFolder });
  } finally {
    await client.end();
  }
}

/** The bot and worker wait here until the api has applied every migration in this build. */
export async function waitForMigrations(db: Db, log: (msg: string) => void) {
  const journal = JSON.parse(readFileSync(`${migrationsFolder}/meta/_journal.json`, "utf8")) as { entries: { when: number }[] };
  const latest = Math.max(...journal.entries.map((e) => e.when));
  for (;;) {
    try {
      const res = await db.$client.query("select max(created_at)::bigint as latest from drizzle.__drizzle_migrations");
      if (Number(res.rows[0]?.latest ?? 0) >= latest) return;
      log("Waiting for the api to apply migrations");
    } catch (err) {
      log(`Waiting for the database: ${(err as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/**
 * Takes the "only one bot" lock, waiting while another copy holds it. Two bots on one WhatsApp
 * session disconnect each other. `onLost` runs if the connection holding the lock dies.
 */
export async function acquireBotLock(url: string, onWait: () => void, onLost: () => void) {
  const client = new pg.Client({ connectionString: url, keepAlive: true });
  await client.connect();
  let released = false;
  const lost = () => { if (!released) { released = true; onLost(); } };
  client.on("error", lost);
  client.on("end", lost);
  for (;;) {
    const res = await client.query("select pg_try_advisory_lock(710002) as ok");
    if (res.rows[0].ok) break;
    onWait();
    await new Promise((r) => setTimeout(r, 3000));
  }
  return async () => { released = true; await client.end(); };
}
