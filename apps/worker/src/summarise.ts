import { and, eq } from "drizzle-orm";
import { blockPrompt, cleanText, explainPrompt, formatChat, planRange, readSettings, summaryPrompt, toWhatsApp, uniqueNames, wrapChat, type AskResult, type ExplainJob, type SummariseJob } from "@wa/core";
import { addTermsSeen, allNamedMembers, blocks, costSince, createPage, firstSeqAfter, isPrivate, messageByWaId, messagesInRange, pendingInRange, summaries, termsSeen, type Group } from "@wa/db";
import { jidOf, loadGroup, loadMember, pageUrl, type Deps } from "./deps.ts";

/** Gives voice notes and images still being processed a moment to finish. */
async function settle(d: Deps, groupId: number, from: number, to: number) {
  const until = Date.now() + d.enrichWaitMs;
  while (Date.now() < until && (await pendingInRange(d.db, groupId, from, to)) > 0) await new Promise((r) => setTimeout(r, 1000));
}

async function blockNotes(d: Deps, group: Group, from: number, to: number, names: Map<number, string>): Promise<string> {
  const where = and(eq(blocks.groupId, group.id), eq(blocks.startSeq, from), eq(blocks.endSeq, to));
  const [cached] = await d.db.select().from(blocks).where(where);
  if (cached) return cached.summary;
  const lines = await messagesInRange(d.db, group.id, from, to);
  if (!lines.length) return "";
  const summary = await d.llm.text({ groupId: group.id, kind: "text", system: blockPrompt(), user: wrapChat(formatChat(lines, names)) });
  await d.db.insert(blocks).values({ groupId: group.id, startSeq: from, endSeq: to, summary }).onConflictDoNothing();
  return summary;
}

/** The text of a range for the final prompt: cached notes for full blocks, real messages at the edges. */
export async function gather(d: Deps, group: Group, from: number, to: number): Promise<{ chat: string; count: number }> {
  await settle(d, group.id, from, to);
  const names = uniqueNames(await allNamedMembers(d.db, group.id));
  const count = (await messagesInRange(d.db, group.id, from, to)).length;
  if (!count) return { chat: "", count };
  const parts: string[] = [];
  for (const seg of planRange(from, to, readSettings(group.settings).blockSize)) {
    if (seg.kind === "block") {
      const notes = await blockNotes(d, group, seg.from, seg.to, names);
      if (notes) parts.push(`Notes on messages #${seg.from} to #${seg.to}:\n${notes}`);
    } else {
      const lines = await messagesInRange(d.db, group.id, seg.from, seg.to);
      if (lines.length) parts.push(`Messages:\n${formatChat(lines, names)}`);
    }
  }
  return { chat: wrapChat(parts.join("\n\n")), count };
}

/** What to tell someone when the group's AI budget is used up, or null if it isn't. */
export async function overBudget(d: Deps, group: Group): Promise<string | null> {
  const s = readSettings(group.settings);
  if ((await costSince(d.db, group.id, "month")) >= s.monthlyBudgetUsd) return "This group has used its AI budget for this month.";
  if ((await costSince(d.db, group.id, "day")) >= s.dailyBudgetUsd) return "This group has used its AI budget for today. Try again tomorrow.";
  return null;
}

/** Who to answer, or null when "only me" mode was turned on after a member asked. */
async function asker(d: Deps, job: SummariseJob | ExplainJob, key: string) {
  if (job.memberId === null) return { member: null, level: job.level, length: job.length, send: async (message: string): Promise<AskResult> => ({ message }) };
  if (await isPrivate(d.db)) return null;
  const member = await loadMember(d.db, job.memberId);
  return { member, level: member.level, length: member.summaryLength, send: (text: string) => d.queues.send(jidOf(member), text, { key: `out-${key}` }) };
}

export async function summarise(d: Deps, job: SummariseJob, key: string): Promise<AskResult | void> {
  const group = await loadGroup(d.db, job.groupId);
  const who = await asker(d, job, key);
  if (!who) return;
  const { member, send } = who;
  const s = readSettings(group.settings);
  const spent = await overBudget(d, group);
  if (spent) return send(spent);

  const dayAgo = async () => firstSeqAfter(d.db, group.id, new Date(Date.now() - 24 * 3_600_000));
  let from: number | null;
  let note = "";
  if (job.range.kind === "count") from = job.to - job.range.count + 1;
  else if (job.range.kind === "hours") from = await firstSeqAfter(d.db, group.id, new Date(Date.now() - job.range.hours * 3_600_000));
  else {
    const quoted = job.range.waId ? await messageByWaId(d.db, group.id, job.range.waId) : undefined;
    from = quoted ? quoted.seq + 1 : await dayAgo();
    if (!quoted) note = job.range.waId ? "I don't have the message you replied to, so this covers the last 24 hours." : "This covers the last 24 hours. Reply to the last message you read to start from there.";
  }
  if (from === null || from > job.to) return send(`You're all caught up on *${group.name}*.`);
  from = Math.max(from, 1);
  if (job.to - from + 1 > s.maxMessages) {
    from = job.to - s.maxMessages + 1;
    note = `${note} There was a lot, so this covers the latest ${s.maxMessages} messages.`.trim();
  }

  const { chat, count } = await gather(d, group, from, job.to);
  if (!count) return send(`You're all caught up on *${group.name}*.`);
  const level = who.level ?? s.defaultLevel;
  const web = !member || s.summaryFormat === "link";
  const out = await d.llm.summary({
    groupId: group.id, kind: "text", user: chat,
    system: summaryPrompt({ level, length: who.length, language: s.language, knownTerms: member ? await termsSeen(d.db, member.id) : [], web }),
  });
  const text = web ? out.summary.trim() : toWhatsApp(out.summary);
  if (!member) {
    const [saved] = await d.db.insert(summaries).values({ kind: "summary", groupId: group.id, level, startSeq: from, endSeq: job.to, text: note ? `_${note}_\n\n${text}` : text }).returning();
    return { answerId: saved!.id };
  }
  await d.db.insert(summaries).values({ kind: "summary", groupId: group.id, memberId: member.id, level, startSeq: from, endSeq: job.to, text });
  await addTermsSeen(d.db, member.id, out.explainedTerms);
  if (web) {
    const token = await createPage(d.db, { key: `summary-${key}`, groupId: group.id, memberId: member.id, kind: "summary", markdown: text, note, messageCount: count, startSeq: from, endSeq: job.to, days: s.linkDays });
    const teaser = cleanText(out.teaser).replace(/\s+/g, " ").trim().slice(0, 300);
    const body = `${teaser ? `${teaser}\n\n` : ""}Read it here (${count} ${count === 1 ? "message" : "messages"}):\n${pageUrl(d, token)}`;
    if (s.linkPlace === "group" && job.inGroup) {
      const jid = member.lid ?? jidOf(member);
      return d.queues.send(group.jid, `@${jid.split("@")[0]} your summary is ready. ${body}`, { key: `out-${key}`, mentions: [jid] });
    }
    return send(`*${group.name}*\n${body}`);
  }
  await send(`*${group.name}* · ${count} ${count === 1 ? "message" : "messages"}\n${note ? `_${note}_\n` : ""}\n${text}`);
}

export async function explainTerm(d: Deps, job: ExplainJob, key: string): Promise<AskResult | void> {
  const group = await loadGroup(d.db, job.groupId);
  const who = await asker(d, job, key);
  if (!who) return;
  const { member, send } = who;
  const s = readSettings(group.settings);
  const level = who.level ?? s.defaultLevel;
  const spent = await overBudget(d, group);
  if (spent) return send(spent);
  const text = await d.llm.text({ groupId: group.id, kind: "text", system: explainPrompt(level, s.language), user: job.term });
  const [saved] = await d.db.insert(summaries).values({ kind: "explain", term: job.term, groupId: group.id, memberId: member?.id ?? null, level, text: toWhatsApp(text) }).returning();
  if (!member) return { answerId: saved!.id };
  await addTermsSeen(d.db, member.id, [job.term]);
  await send(toWhatsApp(text));
}
