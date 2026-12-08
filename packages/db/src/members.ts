import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { Db, Tx } from "./client.ts";
import { groupMembers, groups, memberNameHistory, members, memberTermsSeen, messages, pages, summaries } from "./schema.ts";

export type Member = typeof members.$inferSelect;
export type Identity = { lid?: string | null; pn?: string | null; pushName?: string | null; verifiedName?: string | null; username?: string | null };

/** Finds or creates the person behind a WhatsApp identity, merging two rows once WhatsApp links a LID to a phone. */
export async function resolveMember(db: Db, who: Identity): Promise<Member> {
  if (!who.lid && !who.pn) throw new Error("resolveMember needs a lid or a phone number");
  try {
    return await resolveOnce(db, who);
  } catch (err) {
    // Two messages from a new person at the same time: the other one created the row.
    const code = (err as { code?: string; cause?: { code?: string } }).cause?.code ?? (err as { code?: string }).code;
    if (code === "23505") return resolveOnce(db, who);
    throw err;
  }
}

async function resolveOnce(db: Db, who: Identity): Promise<Member> {
  return db.transaction(async (tx) => {
    const conds = [who.lid ? eq(members.lid, who.lid) : undefined, who.pn ? eq(members.pn, who.pn) : undefined].filter((c) => c !== undefined);
    const found = await tx.select().from(members).where(or(...conds)).orderBy(members.id).for("update");
    let row = found[0];
    if (!row) {
      [row] = await tx.insert(members).values({ lid: who.lid ?? null, pn: who.pn ?? null }).returning();
      row = row!;
    }
    if (found[1]) await mergeInto(tx, row, found[1]);
    const other = found[1];
    const pushName = who.pushName || row.pushName || other?.pushName || null;
    if (who.pushName && who.pushName !== row.pushName) {
      await tx.insert(memberNameHistory).values({ memberId: row.id, name: who.pushName, source: "push_name" });
    }
    const [updated] = await tx.update(members).set({
      // An id WhatsApp sent us now always wins over what we had.
      lid: who.lid ?? row.lid ?? other?.lid ?? null,
      pn: who.pn ?? row.pn ?? other?.pn ?? null,
      pushName,
      verifiedName: who.verifiedName || row.verifiedName || other?.verifiedName || null,
      username: who.username || row.username || other?.username || null,
      customName: row.customName ?? other?.customName ?? null,
      level: row.level ?? other?.level ?? null,
      lastSeen: new Date(),
    }).where(eq(members.id, row.id)).returning();
    return updated!;
  });
}

async function mergeInto(tx: Tx, keep: Member, drop: Member) {
  await tx.update(messages).set({ memberId: keep.id }).where(eq(messages.memberId, drop.id));
  await tx.update(summaries).set({ memberId: keep.id }).where(eq(summaries.memberId, drop.id));
  await tx.update(pages).set({ memberId: keep.id }).where(eq(pages.memberId, drop.id));
  await tx.update(memberNameHistory).set({ memberId: keep.id }).where(eq(memberNameHistory.memberId, drop.id));
  await tx.execute(sql`insert into member_terms_seen (member_id, term, first_explained_at)
    select ${keep.id}, term, first_explained_at from member_terms_seen where member_id = ${drop.id} on conflict do nothing`);
  await tx.execute(sql`insert into group_members (group_id, member_id, active, subscribed, last_spoke)
    select group_id, ${keep.id}, active, subscribed, last_spoke from group_members where member_id = ${drop.id}
    on conflict (group_id, member_id) do update set active = group_members.active or excluded.active,
      subscribed = group_members.subscribed or excluded.subscribed,
      last_spoke = greatest(group_members.last_spoke, excluded.last_spoke)`);
  await tx.delete(members).where(eq(members.id, drop.id));
}

export async function setMembership(db: Tx, groupId: number, memberId: number, active: boolean) {
  await db.insert(groupMembers).values({ groupId, memberId, active })
    .onConflictDoUpdate({ target: [groupMembers.groupId, groupMembers.memberId], set: { active } });
}

/** Makes the group's active members exactly `memberIds`: people who left can't ask for summaries any more. */
export async function syncMembership(db: Db, groupId: number, memberIds: number[]) {
  await db.transaction(async (tx) => {
    await tx.update(groupMembers).set({ active: false }).where(eq(groupMembers.groupId, groupId));
    for (const id of new Set(memberIds)) await setMembership(tx, groupId, id, true);
  });
}

/** Active groups this person is in now, the one they last spoke in first. */
export async function activeGroupsOf(db: Db, memberId: number) {
  const rows = await db.select({ group: groups, subscribed: groupMembers.subscribed }).from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(and(eq(groupMembers.memberId, memberId), eq(groupMembers.active, true), eq(groups.status, "active")))
    .orderBy(sql`${groupMembers.lastSpoke} desc nulls last`);
  return rows;
}

export async function setSubscribed(db: Db, memberId: number, groupIds: number[], subscribed: boolean) {
  if (!groupIds.length) return;
  await db.update(groupMembers).set({ subscribed }).where(and(eq(groupMembers.memberId, memberId), inArray(groupMembers.groupId, groupIds)));
}

export async function subscribersOf(db: Db, groupId: number): Promise<Member[]> {
  const rows = await db.select({ m: members }).from(groupMembers).innerJoin(members, eq(members.id, groupMembers.memberId))
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.active, true), eq(groupMembers.subscribed, true)));
  return rows.map((r) => r.m);
}

export async function termsSeen(db: Db, memberId: number, limit = 200): Promise<string[]> {
  const rows = await db.select({ term: memberTermsSeen.term }).from(memberTermsSeen)
    .where(eq(memberTermsSeen.memberId, memberId)).orderBy(desc(memberTermsSeen.firstExplainedAt)).limit(limit);
  return rows.map((r) => r.term);
}

export async function addTermsSeen(db: Db, memberId: number, terms: string[]) {
  const clean = [...new Set(terms.map((t) => t.trim().toLowerCase().slice(0, 60)).filter(Boolean))].slice(0, 50);
  if (clean.length) await db.insert(memberTermsSeen).values(clean.map((term) => ({ memberId, term }))).onConflictDoNothing();
}

/** Names that more than one person uses, so summaries can tell them apart. */
export async function allNamedMembers(db: Db, groupId: number): Promise<Member[]> {
  const rows = await db.selectDistinct({ m: members }).from(messages).innerJoin(members, eq(members.id, messages.memberId))
    .where(and(eq(messages.groupId, groupId), isNotNull(messages.memberId)));
  return rows.map((r) => r.m);
}

/** On request: erases a person's messages and everything about them. */
export async function eraseMember(db: Db, memberId: number) {
  await db.transaction(async (tx) => {
    // Cached summaries may quote them, so those go too and are rebuilt when needed.
    await tx.execute(sql`delete from blocks b using messages m where m.member_id = ${memberId} and m.group_id = b.group_id and m.seq between b.start_seq and b.end_seq`);
    await tx.execute(sql`delete from summaries s using messages m where m.member_id = ${memberId} and m.group_id = s.group_id and m.seq between s.start_seq and s.end_seq`);
    await tx.execute(sql`delete from pages p using messages m where m.member_id = ${memberId} and m.group_id = p.group_id and m.seq between p.start_seq and p.end_seq`);
    await tx.execute(sql`delete from recaps where group_id in (select group_id from messages where member_id = ${memberId})`);
    await tx.delete(messages).where(eq(messages.memberId, memberId));
    await tx.delete(members).where(eq(members.id, memberId));
  });
}

/** Looks a person up without creating them. */
export async function findMember(db: Db, who: Identity): Promise<Member | undefined> {
  const conds = [who.lid ? eq(members.lid, who.lid) : undefined, who.pn ? eq(members.pn, who.pn) : undefined].filter((c) => c !== undefined);
  if (!conds.length) return undefined;
  return (await db.select().from(members).where(or(...conds)).limit(1))[0];
}
