import pg from "pg";
import { createLogger, createQueues, type Llm } from "@wa/core";
import { createDb, runMigrations } from "@wa/db";

export const PG = process.env.TEST_PG_URL ?? "postgresql://wa:wa@localhost:5440/wa";
export const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6390/9";
export const DB_URL = PG.replace(/\/[^/]*$/, "/wa_test");
export const log = createLogger("test", "silent");

/** A fresh, migrated database and empty queues. */
export async function fresh() {
  const admin = new pg.Client({ connectionString: PG });
  await admin.connect();
  await admin.query("drop database if exists wa_test with (force)");
  await admin.query("create database wa_test");
  await admin.end();
  await runMigrations(DB_URL);
  const queues = createQueues(REDIS_URL, "test");
  for (const q of [queues.enrich, queues.tasks, queues.outbox]) await q.obliterate({ force: true });
  const db = createDb(DB_URL);
  return { db, queues, close: async () => { await queues.close(); await db.close(); } };
}

export function fakeLlm() {
  const calls: { method: string; system: string; user: string }[] = [];
  const llm: Llm = {
    text: async (o) => { calls.push({ method: "text", system: o.system, user: o.user }); return `notes ${calls.length}`; },
    summary: async (o) => { calls.push({ method: "summary", system: o.system, user: o.user }); return { summary: "**Ravi** said ship it", explainedTerms: ["CAC"], teaser: "Ship it\non Friday" }; },
    image: async (o) => { calls.push({ method: "image", system: o.system, user: "" }); return "a slide"; },
    transcribe: async () => { calls.push({ method: "transcribe", system: "", user: "" }); return "move the launch"; },
  };
  return { llm, calls };
}
