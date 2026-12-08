import { randomBytes } from "node:crypto";
import { and, eq, gt, gte, lt, lte } from "drizzle-orm";
import type { Db, Tx } from "./client.ts";
import { groups, pages } from "./schema.ts";

export type NewPage = Omit<typeof pages.$inferInsert, "id" | "token" | "expiresAt" | "createdAt"> & { days: number };

export async function pageByKey(db: Db, key: string) {
  return (await db.select().from(pages).where(and(eq(pages.key, key), gt(pages.expiresAt, new Date()))))[0];
}

/** Saves a page and returns its secret token. The same key always gives the same page. */
export async function createPage(db: Db, { days, ...page }: NewPage): Promise<string> {
  const token = randomBytes(18).toString("base64url"); // 144 random bits: can't be guessed
  const [row] = await db.insert(pages).values({ ...page, token, expiresAt: new Date(Date.now() + days * 86_400_000) }).onConflictDoNothing({ target: pages.key }).returning();
  return row?.token ?? (await db.select().from(pages).where(eq(pages.key, page.key)))[0]!.token;
}

/** What the public may see of a page: nothing about who asked. */
export async function publicPage(db: Db, token: string) {
  const [row] = await db.select({
    group: groups.name, timezoneSettings: groups.settings, kind: pages.kind, markdown: pages.markdown, note: pages.note,
    messageCount: pages.messageCount, createdAt: pages.createdAt, expiresAt: pages.expiresAt,
  }).from(pages).innerJoin(groups, eq(groups.id, pages.groupId)).where(and(eq(pages.token, token), gt(pages.expiresAt, new Date())));
  return row;
}

/** Removes pages that may quote a message which has been erased. */
export async function dropPagesAt(db: Tx, groupId: number, seq: number) {
  await db.delete(pages).where(and(eq(pages.groupId, groupId), lte(pages.startSeq, seq), gte(pages.endSeq, seq)));
}
export const dropExpiredPages = (db: Db) => db.delete(pages).where(lt(pages.expiresAt, new Date()));
