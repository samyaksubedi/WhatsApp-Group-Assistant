import { and, eq } from "drizzle-orm";
import { greeting, planStagger, readSettings, recapPrompt, toWhatsApp, type RecapJob } from "@wa/core";
import { createPage, dropExpiredPages, firstSeqAfter, groups, isPrivate, pageByKey, recaps, subscribersOf, summaries, type Level } from "@wa/db";
import { jidOf, loadGroup, loadMember, pageUrl, type Deps } from "./deps.ts";
import { gather, overBudget } from "./summarise.ts";

export function localTime(now: Date, timeZone: string): { day: string; minutes: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** Every minute: queue the recap of each group whose time has come (up to 2 hours late, after a restart). */
export async function tick(d: Deps, now = new Date()): Promise<void> {
  await dropExpiredPages(d.db);
  for (const group of await d.db.select().from(groups).where(eq(groups.status, "active"))) {
    const s = readSettings(group.settings);
    if (!s.recapEnabled) continue;
    const { day, minutes } = localTime(now, s.timezone);
    const [h, m] = s.recapTime.split(":").map(Number);
    if (!s.recapDays.includes(new Date(`${day}T00:00:00Z`).getUTCDay())) continue;
    const late = minutes - (h! * 60 + m!);
    if (late < 0 || late >= 120) continue;
    const done = await d.db.select({ id: recaps.id }).from(recaps).where(and(eq(recaps.groupId, group.id), eq(recaps.day, day))).limit(1);
    if (!done.length) await d.queues.tasks.add("recap", { type: "recap", groupId: group.id, day }, { jobId: `recap-${group.id}-${day}-${s.recapTime.replace(":", "")}` }); // a new time that day tries again
  }
}

const linkText = (d: Deps, token: string, count: number) => `Read it here (${count} ${count === 1 ? "message" : "messages"}):\n${pageUrl(d, token)}`;

export async function recap(d: Deps, job: RecapJob): Promise<void> {
  const group = await loadGroup(d.db, job.groupId);
  const s = readSettings(group.settings);
  const extra = Boolean(job.testMemberId ?? job.runId); // never becomes the day's real recap
  const run = `${group.id}-${job.day}${job.runId ? `-${job.runId}` : ""}`;
  const test = job.testMemberId ? await loadMember(d.db, job.testMemberId) : null;
  const solo = await isPrivate(d.db); // "only me" mode: it's only saved, for the panel
  if (solo && test) return;
  const people = test ? [test] : !solo && s.recapDelivery === "dm" ? await subscribersOf(d.db, group.id) : [];
  const toGroup = !test && s.recapDelivery === "group";
  if (!solo && !toGroup && !people.length) return;
  const from = await firstSeqAfter(d.db, group.id, new Date(Date.now() - s.recapHours * 3_600_000));
  if (from === null) {
    if (test) await d.queues.send(jidOf(test), `Nothing was said in *${group.name}* in the last ${s.recapHours} hours, so there's no recap.`);
    return;
  }

  // At most one version per level, never one per person.
  const levelOf = (m: { level: Level | null }) => m.level ?? s.defaultLevel;
  const levels = solo || toGroup ? [s.defaultLevel] : [...new Set(people.map(levelOf))];
  const versions = new Map<Level, string>();
  let gathered: { chat: string; count: number } | null = null;
  const web = !solo && s.recapFormat === "link";
  for (const level of levels) {
    const pageKey = `recap-${run}-${level}${test ? `-test-${Date.now()}` : ""}`;
    const made = web ? await pageByKey(d.db, pageKey) : undefined;
    if (made) { versions.set(level, linkText(d, made.token, made.messageCount)); continue; }
    const [saved] = extra ? [] : await d.db.select().from(recaps).where(and(eq(recaps.groupId, group.id), eq(recaps.day, job.day), eq(recaps.level, level)));
    let text = saved?.text;
    if (!text) {
      if (await overBudget(d, group)) { d.log.warn({ group: group.id }, "recap skipped: over budget"); return; }
      gathered ??= await gather(d, group, from, group.lastSeq);
      if (!gathered.count) return;
      const written = await d.llm.text({ groupId: group.id, kind: "text", system: recapPrompt({ level, s, web: web || solo }), user: gathered.chat });
      text = web || solo ? written : toWhatsApp(written);
      await d.db.insert(summaries).values({ kind: "recap", groupId: group.id, memberId: test?.id ?? null, level, startSeq: from, endSeq: group.lastSeq, text });
      if (!extra) await d.db.insert(recaps).values({ groupId: group.id, day: job.day, level, text }).onConflictDoNothing();
    }
    if (web) {
      gathered ??= await gather(d, group, from, group.lastSeq);
      const token = await createPage(d.db, { key: pageKey, groupId: group.id, kind: "recap", markdown: text, messageCount: gathered.count, startSeq: from, endSeq: group.lastSeq, days: s.linkDays });
      versions.set(level, linkText(d, token, gathered.count));
    } else versions.set(level, toWhatsApp(text));
  }

  if (solo) return;
  if (toGroup) return d.queues.send(group.jid, `*${greeting()}*\n\n${versions.get(s.defaultLevel)}`, { key: `recap-${run}` });
  const times = test ? [0] : planStagger(people.length, s);
  for (const [i, m] of people.entries()) {
    const stop = test ? "" : "\n\n_Send /stop to leave the recap._";
    await d.queues.send(jidOf(m), `*${greeting()}* · ${group.name}\n\n${versions.get(levelOf(m))}${stop}`, { delay: times[i]!, ...(test ? {} : { key: `recap-${run}-${m.id}` }) });
  }
}
