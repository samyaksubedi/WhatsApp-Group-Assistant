import { and, eq, gte, sql } from "drizzle-orm";
import type { Db } from "./client.ts";
import { botState, usage } from "./schema.ts";

export type BotStatus = { connection: "connecting" | "qr" | "open" | "closed" | "banned"; qr?: string; phone?: string; lastError?: string; since: string };

export async function setState(db: Db, key: string, value: unknown) {
  await db.insert(botState).values({ key, value }).onConflictDoUpdate({ target: botState.key, set: { value, updatedAt: new Date() } });
}
export async function getState<T>(db: Db, key: string): Promise<{ value: T; updatedAt: Date } | null> {
  const [row] = await db.select().from(botState).where(eq(botState.key, key));
  return row ? { value: row.value as T, updatedAt: row.updatedAt } : null;
}
/** Reads a state row and removes it, so a request is handled once. */
export async function takeState<T>(db: Db, key: string): Promise<T | null> {
  const [row] = await db.delete(botState).where(eq(botState.key, key)).returning();
  return row ? (row.value as T) : null;
}

export async function costSince(db: Db, groupId: number, period: "day" | "month"): Promise<number> {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  if (period === "month") start.setUTCDate(1);
  const [r] = await db.select({ c: sql<number>`coalesce(sum(${usage.costUsd}), 0)::float8` }).from(usage)
    .where(and(eq(usage.groupId, groupId), gte(usage.createdAt, start)));
  return r!.c;
}
