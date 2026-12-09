import { and, asc, count, eq, gt, gte, lte, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Db, Tx } from "./client.ts";
import { blocks, groupMembers, groups, members, messages } from "./schema.ts";

export type Group = typeof groups.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type NewMessage = Omit<typeof messages.$inferInsert, "id" | "seq">;

export async function upsertGroup(db: Db, jid: string, name: string): Promise<Group> {
  const [row] = await db.insert(groups).values({ jid, name }).onConflictDoUpdate({ target: groups.jid, set: { name } }).returning();
  return row!;
}

export async function groupByJid(db: Db, jid: string): Promise<Group | undefined> {
  return (await db.select().from(groups).where(eq(groups.jid, jid)))[0];
}

/** Saves a message with the group's next sequence number. Returns null if it was already saved. */
export async function saveMessage(db: Db, msg: NewMessage): Promise<Message | null> {
  return db.transaction(async (tx) => {
    // Locking the group row keeps sequence numbers gap-free.
    const [g] = await tx.select({ lastSeq: groups.lastSeq }).from(groups).where(eq(groups.id, msg.groupId)).for("update");
    const dup = await tx.select({ id: messages.id }).from(messages).where(and(eq(messages.groupId, msg.groupId), eq(messages.waId, msg.waId)));
    if (!g || dup.length) return null;
    const seq = g.lastSeq + 1;
    const [row] = await tx.insert(messages).values({ ...msg, seq }).returning();
    await tx.update(groups).set({ lastSeq: seq }).where(eq(groups.id, msg.groupId));
    if (msg.memberId) {
      await tx.insert(groupMembers).values({ groupId: msg.groupId, memberId: msg.memberId, lastSpoke: msg.sentAt })
        .onConflictDoUpdate({ target: [groupMembers.groupId, groupMembers.memberId], set: { active: true, lastSpoke: msg.sentAt } });
    }
    return row!;
  });
}

export async function messageByWaId(db: Db, groupId: number, waId: string) {
  return (await db.select().from(messages).where(and(eq(messages.groupId, groupId), eq(messages.waId, waId))))[0];
}

/** Cached block summaries covering a changed message are wrong now; they're rebuilt when next needed. */
export async function dropBlocksAt(db: Tx, groupId: number, seq: number) {
  await db.delete(blocks).where(and(eq(blocks.groupId, groupId), lte(blocks.startSeq, seq), gte(blocks.endSeq, seq)));
}

export async function editMessage(db: Db, groupId: number, waId: string, editorId: number, text: string) {
  const msg = await messageByWaId(db, groupId, waId);
  if (!msg || msg.memberId !== editorId) return; // only the author can edit
  await db.update(messages).set({ text, edited: true }).where(eq(messages.id, msg.id));
  await dropBlocksAt(db, groupId, msg.seq);
}

export async function markDeleted(db: Db, groupId: number, waId: string) {
  const [msg] = await db.update(messages).set({ deleted: true }).where(and(eq(messages.groupId, groupId), eq(messages.waId, waId))).returning();
  if (msg) await dropBlocksAt(db, groupId, msg.seq);
}

export async function messagesInRange(db: Db, groupId: number, from: number, to: number) {
  const parent = alias(messages, "parent");
  const parentMember = alias(members, "parent_member");
  return db.select({ msg: messages, member: members, parentSeq: parent.seq, parentMember }).from(messages)
    .leftJoin(members, eq(members.id, messages.memberId))
    .leftJoin(parent, and(eq(parent.groupId, messages.groupId), eq(parent.waId, messages.replyToWaId)))
    .leftJoin(parentMember, eq(parentMember.id, parent.memberId))
    .where(and(eq(messages.groupId, groupId), gte(messages.seq, from), lte(messages.seq, to), eq(messages.deleted, false), eq(messages.isCommand, false)))
    .orderBy(asc(messages.seq));
}

export async function pendingInRange(db: Db, groupId: number, from: number, to: number): Promise<number> {
  const [r] = await db.select({ n: count() }).from(messages)
    .where(and(eq(messages.groupId, groupId), gte(messages.seq, from), lte(messages.seq, to), eq(messages.enrichmentStatus, "pending"), eq(messages.deleted, false)));
  return r!.n;
}

/** The last message sent at or before `until`, or null when there is none. */
export async function lastSeqUntil(db: Db, groupId: number, until: Date): Promise<number | null> {
  const [r] = await db.select({ seq: sql<number | null>`max(${messages.seq})` }).from(messages)
    .where(and(eq(messages.groupId, groupId), lte(messages.sentAt, until)));
  return r?.seq ?? null;
}

/** The first message sent after `since`, or null when there is none. */
export async function firstSeqAfter(db: Db, groupId: number, since: Date): Promise<number | null> {
  const [r] = await db.select({ seq: sql<number | null>`min(${messages.seq})` }).from(messages)
    .where(and(eq(messages.groupId, groupId), gt(messages.sentAt, since)));
  return r?.seq ?? null;
}
