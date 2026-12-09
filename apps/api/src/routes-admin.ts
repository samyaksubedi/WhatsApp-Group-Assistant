import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, gt, gte, ilike, inArray, isNull, lt, max, or, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import QRCode from "qrcode";
import { z } from "zod";
import { cleanName, cleanText, groupSettingsSchema, LEVELS, nameOf, readSettings, type AskResult, type SummariseRange } from "@wa/core";
import { adminUsers, auditLog, blocks, createPage, dropBlocksAt, dropPagesAt, eraseEverything, eraseMember, getState, groupMembers, groups, isPrivate, memberNameHistory, members, messages, pageByKey, pages, setState, summaries, usage, type BotStatus } from "@wa/db";
import { audit, HttpError, idParam, type ApiDeps } from "./app.ts";
import { createResetToken, normalEmail } from "./auth.ts";

const page = z.object({ before: z.coerce.number().int().positive().optional(), groupId: z.coerce.number().int().positive().optional(), q: z.string().trim().max(100).optional() });
const TYPES = ["text", "link", "voice", "image", "video", "document", "poll", "location", "contact", "other", "command"] as const;
// Links and commands are text messages, but worth finding on their own.
const typeOf = sql<(typeof TYPES)[number]>`case when ${messages.isCommand} then 'command' when ${messages.type} = 'text' and ${messages.text} ~* 'https?://' then 'link' else ${messages.type} end`;
const messageQuery = page.extend({ type: z.enum(TYPES).optional(), sort: z.enum(["newest", "oldest", "type"]).default("newest"), offset: z.coerce.number().int().min(0).max(100_000).default(0) });
const answerQuery = page.extend({ kind: z.enum(["summary", "explain", "recap"]).optional() });
const PAGE = 50;
const like = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;
const startOfDay = () => { const t = new Date(); t.setUTCHours(0, 0, 0, 0); return t; };
const daysAgo = (n: number) => new Date(startOfDay().getTime() - n * 86_400_000);
/** The page an admin made to share an answer publicly. */
const shareKey = (answerId: number) => `share-${answerId}`;

export async function adminRoutes(app: FastifyInstance, d: ApiDeps) {
  const { db, queues } = d;
  const queueOf = (name: string) => {
    const q = { enrich: queues.enrich, tasks: queues.tasks, outbox: queues.outbox }[name];
    if (!q) throw new HttpError(404, "Not found");
    return q;
  };

  app.get("/overview", async (req) => {
    const today = startOfDay();
    const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const cost = async (since: Date) => (await db.select({ c: sql<number>`coalesce(sum(${usage.costUsd}),0)::float8` }).from(usage).where(gte(usage.createdAt, since)))[0]!.c;
    const day = (col: unknown) => sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD')`;
    const [solo, state, msgs, sums, costToday, costMonth, counts, msgDays, costDays] = await Promise.all([
      isPrivate(db),
      getState<BotStatus>(db, "status"),
      db.select({ n: count() }).from(messages).where(gte(messages.sentAt, today)),
      db.select({ n: count() }).from(summaries).where(gte(summaries.createdAt, today)),
      cost(today), cost(monthStart),
      Promise.all([queues.enrich, queues.tasks, queues.outbox].map((q) => q.getJobCounts("waiting", "active", "delayed", "failed"))),
      db.select({ day: day(messages.sentAt), n: count() }).from(messages).where(gte(messages.sentAt, daysAgo(13))).groupBy(sql`1`),
      db.select({ day: day(usage.createdAt), c: sql<number>`sum(${usage.costUsd})::float8` }).from(usage).where(gte(usage.createdAt, daysAgo(13))).groupBy(sql`1`),
    ]);
    // The bot refreshes its status every minute, so an old one means it isn't running.
    const alive = state && Date.now() - state.updatedAt.getTime() < 3 * 60_000;
    const { qr, ...status } = state?.value ?? { connection: "closed" as const, since: new Date().toISOString() };
    const showQr = alive && qr && status.connection === "qr" && req.user!.role === "owner";
    return {
      private: solo,
      bot: alive ? status : { ...status, connection: "offline", lastError: "The bot process isn't running" },
      qr: showQr ? await QRCode.toDataURL(qr, { margin: 1, width: 280 }) : null,
      messagesToday: msgs[0]!.n, summariesToday: sums[0]!.n, costToday, costMonth,
      pendingJobs: counts.reduce((t, c) => t + (c.waiting ?? 0) + (c.active ?? 0) + (c.delayed ?? 0), 0),
      failedJobs: counts.reduce((t, c) => t + (c.failed ?? 0), 0),
      days: Array.from({ length: 14 }, (_, i) => {
        const key = daysAgo(13 - i).toISOString().slice(0, 10);
        return { day: key, messages: msgDays.find((x) => x.day === key)?.n ?? 0, cost: costDays.find((x) => x.day === key)?.c ?? 0 };
      }),
    };
  });

  app.post("/bot/reconnect", async (req) => {
    await setState(db, "request", "reconnect");
    await audit(d, req, "bot.reconnect");
    return { ok: true };
  });

  app.post("/bot/unlink", async (req) => {
    await queues.clearOutbox(); // those were written for the old account to send
    await setState(db, "unlink", true);
    await audit(d, req, "bot.unlink");
    return { ok: true };
  });

  // "Only me" mode
  app.get("/mode", async () => ({ private: await isPrivate(db) }));
  app.patch("/mode", async (req) => {
    const body = z.object({ private: z.boolean() }).parse(req.body);
    await setState(db, "private", body.private);
    if (body.private) await queues.clearOutbox(); // so nothing is sent late if it's turned off again
    await audit(d, req, "mode.update", body);
    return { ok: true };
  });

  app.post("/data/delete", async (req) => {
    z.object({ confirm: z.literal("DELETE", { message: "Type DELETE to confirm" }) }).parse(req.body);
    await queues.clear();
    await eraseEverything(db);
    await setState(db, "request", "sync"); // list the groups again, for approval
    await audit(d, req, "data.delete");
    return { ok: true };
  });

  // Questions asked in the panel. The answer is saved and shown there, never sent on WhatsApp.
  app.post("/ask", async (req) => {
    const base = { groupId: z.number().int(), level: z.enum(LEVELS), length: z.enum(["short", "normal", "detailed"]).default("normal") };
    const body = z.discriminatedUnion("type", [
      z.object({ ...base, type: z.literal("explain"), term: z.string().trim().min(1).max(80) }),
      z.object({ ...base, type: z.literal("summarise"), range: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("new") }),
        z.object({ kind: z.literal("count"), count: z.number().int().min(1).max(100_000) }),
        z.object({ kind: z.literal("hours"), hours: z.number().positive().max(168) }),
      ]) }),
    ]).parse(req.body);
    const g = await loadGroup(body.groupId);
    const asker = { groupId: g.id, memberId: null, level: body.level, length: body.length };
    const opts = { jobId: `ask-${randomUUID()}`, attempts: 2, backoff: { type: "fixed", delay: 3000 } };
    if (body.type === "explain") await queues.tasks.add("explain", { ...asker, type: "explain", term: cleanText(body.term) }, opts);
    else {
      let range: SummariseRange;
      if (body.range.kind === "new") {
        // Everything after the last summary made here, or a day's worth the first time.
        const [last] = await db.select({ seq: max(summaries.endSeq) }).from(summaries).where(and(eq(summaries.groupId, g.id), eq(summaries.kind, "summary"), isNull(summaries.memberId)));
        range = last?.seq ? { kind: "count", count: g.lastSeq - last.seq } : { kind: "hours", hours: 24 };
      } else range = body.range;
      await queues.tasks.add("summarise", { ...asker, type: "summarise", to: g.lastSeq, range }, opts);
    }
    return { id: opts.jobId };
  });
  app.get("/ask/:id", async (req) => {
    const { id } = z.object({ id: z.string().regex(/^ask-[\w-]{36}$/) }).parse(req.params);
    const job = await queues.tasks.getJob(id);
    if (!job) throw new HttpError(404, "That question is gone. Please ask again.");
    if (await job.isFailed()) return { done: true, message: "Something went wrong. The Jobs page shows why." };
    const result = (await job.isCompleted()) ? job.returnvalue as AskResult | null : null;
    if (!result) return { done: false };
    if ("message" in result) return { done: true, message: result.message.replace(/\*/g, "") };
    const [a] = await db.select({ text: summaries.text, kind: summaries.kind, createdAt: summaries.createdAt, startSeq: summaries.startSeq, endSeq: summaries.endSeq, group: groups.name })
      .from(summaries).innerJoin(groups, eq(groups.id, summaries.groupId)).where(eq(summaries.id, result.answerId));
    if (!a) return { done: true, message: "That answer was deleted." };
    return { done: true, answerId: result.answerId, ...a };
  });

  // Groups
  const loadGroup = async (id: number) => {
    const [g] = await db.select().from(groups).where(eq(groups.id, id));
    if (!g) throw new HttpError(404, "Group not found");
    return g;
  };
  app.get("/groups", async () => db.select({
    id: groups.id, name: groups.name, jid: groups.jid, status: groups.status, messages: groups.lastSeq,
    members: sql<number>`(select count(*)::int from group_members gm where gm.group_id = "groups"."id" and gm.active)`,
  }).from(groups).orderBy(sql`case ${groups.status} when 'pending' then 0 when 'active' then 1 else 2 end`, groups.name));

  app.get("/groups/:id", async (req) => {
    const g = await loadGroup(idParam(req));
    return { id: g.id, name: g.name, jid: g.jid, status: g.status, settings: readSettings(g.settings) };
  });

  app.patch("/groups/:id", async (req) => {
    const g = await loadGroup(idParam(req));
    const body = z.object({ status: z.enum(["active", "paused"]).optional(), settings: z.record(z.string(), z.unknown()).optional() }).parse(req.body);
    const set: Partial<typeof groups.$inferInsert> = {};
    if (body.status) set.status = body.status;
    if (body.settings) set.settings = groupSettingsSchema.parse({ ...readSettings(g.settings), ...body.settings });
    if (Object.keys(set).length) await db.update(groups).set(set).where(eq(groups.id, g.id));
    if (body.status === "active" && g.status !== "active") await setState(db, "request", "sync"); // fetch the member list
    await audit(d, req, "group.update", { group: g.name, ...body });
    return { ok: true };
  });

  app.post("/groups/:id/test-recap", async (req) => {
    const g = await loadGroup(idParam(req));
    const { memberId } = z.object({ memberId: z.number().int() }).parse(req.body);
    if (await isPrivate(db)) throw new HttpError(400, "Only-me mode is on, so nothing is sent on WhatsApp");
    const [m] = await db.select().from(groupMembers).where(and(eq(groupMembers.groupId, g.id), eq(groupMembers.memberId, memberId), eq(groupMembers.active, true)));
    if (!m) throw new HttpError(404, "That person isn't in this group");
    await queues.tasks.add("recap", { type: "recap", groupId: g.id, day: new Date().toISOString().slice(0, 10), testMemberId: memberId });
    await audit(d, req, "recap.test", { group: g.name, memberId });
    return { ok: true };
  });

  app.post("/groups/:id/send-recap", async (req) => {
    const g = await loadGroup(idParam(req));
    if (g.status !== "active") throw new HttpError(400, "Link the group first");
    const s = readSettings(g.settings);
    if (s.recapDelivery === "dm" && !(await isPrivate(db))) {
      const [r] = await db.select({ n: count() }).from(groupMembers).where(and(eq(groupMembers.groupId, g.id), eq(groupMembers.active, true), eq(groupMembers.subscribed, true)));
      if (!r!.n) throw new HttpError(400, "Nobody has subscribed yet. Members join with /subscribe.");
    }
    // Once per 10 minutes, so a double click can't send it twice.
    const runId = `now${Math.floor(Date.now() / 600_000)}`;
    await queues.tasks.add("recap", { type: "recap", groupId: g.id, day: new Date().toISOString().slice(0, 10), runId }, { jobId: `recap-${g.id}-${runId}` });
    await audit(d, req, "recap.send", { group: g.name });
    return { ok: true };
  });

  // Members
  app.get("/members", async (req) => {
    const { groupId, q } = page.parse(req.query);
    const rows = await db.select({ m: members, subscribed: groupMembers.subscribed, active: groupMembers.active, group: groups.name })
      .from(groupMembers).innerJoin(members, eq(members.id, groupMembers.memberId)).innerJoin(groups, eq(groups.id, groupMembers.groupId))
      .where(and(groupId ? eq(groups.id, groupId) : undefined, q ? or(ilike(members.customName, like(q)), ilike(members.pushName, like(q)), ilike(members.username, like(q)), ilike(members.pn, like(q))) : undefined))
      .orderBy(sql`${groupMembers.lastSpoke} desc nulls last`).limit(500);
    return rows.map(({ m, ...r }) => ({ id: m.id, ...nameOf(m), customName: m.customName, username: m.username, pn: m.pn, lid: m.lid, level: m.level, lastSeen: m.lastSeen, ...r }));
  });
  app.get("/members/:id/names", async (req) => db.select({ name: memberNameHistory.name, seenAt: memberNameHistory.seenAt }).from(memberNameHistory)
    .where(eq(memberNameHistory.memberId, idParam(req))).orderBy(desc(memberNameHistory.id)).limit(50));
  app.patch("/members/:id", async (req) => {
    const body = z.object({ customName: z.string().max(60).nullable().optional(), level: z.enum(LEVELS).nullable().optional() }).parse(req.body);
    const set: Partial<typeof members.$inferInsert> = {};
    if (body.customName !== undefined) set.customName = (body.customName && cleanName(body.customName)) || null;
    if (body.level !== undefined) set.level = body.level;
    if (Object.keys(set).length) await db.update(members).set(set).where(eq(members.id, idParam(req)));
    await audit(d, req, "member.update", { id: idParam(req), ...body });
    return { ok: true };
  });
  app.delete("/members/:id/data", async (req) => {
    await eraseMember(db, idParam(req));
    await audit(d, req, "member.erase", { id: idParam(req) });
    return { ok: true };
  });

  // Messages
  const inMessages = ({ groupId, q }: { groupId?: number | undefined; q?: string | undefined }) =>
    and(groupId ? eq(messages.groupId, groupId) : undefined, q ? or(ilike(messages.text, like(q)), ilike(messages.enrichedText, like(q))) : undefined);
  app.get("/messages/types", async (req) => db.select({ type: typeOf, n: count() }).from(messages).where(inMessages(page.parse(req.query))).groupBy(sql`1`).orderBy(sql`2 desc`));
  app.get("/messages", async (req) => {
    const query = messageQuery.parse(req.query);
    const rows = await db.select({ msg: messages, kind: typeOf, m: members, group: groups.name }).from(messages)
      .leftJoin(members, eq(members.id, messages.memberId)).innerJoin(groups, eq(groups.id, messages.groupId))
      .where(and(inMessages(query), query.type ? sql`${typeOf} = ${query.type}` : undefined))
      .orderBy(...(query.sort === "type" ? [asc(typeOf)] : []), query.sort === "oldest" ? asc(messages.id) : desc(messages.id)).limit(PAGE).offset(query.offset);
    const parents = rows.map((r) => r.msg.replyToWaId).filter((x) => x !== null);
    const quoted = parents.length ? await db.select({ waId: messages.waId, groupId: messages.groupId, text: messages.text, seq: messages.seq }).from(messages).where(inArray(messages.waId, parents)) : [];
    return rows.map(({ msg, kind, m, group }) => {
      const p = quoted.find((x) => x.waId === msg.replyToWaId && x.groupId === msg.groupId);
      return {
        id: msg.id, seq: msg.seq, group, sender: m ? nameOf(m).name : "Unknown", type: kind, text: msg.text, enrichedText: msg.enrichedText,
        enrichmentStatus: msg.enrichmentStatus, canRetry: Boolean(msg.media) && ["failed", "skipped"].includes(msg.enrichmentStatus),
        forwarded: msg.forwarded, edited: msg.edited, deleted: msg.deleted, sentAt: msg.sentAt, replyTo: p ? { seq: p.seq, text: p.text.slice(0, 120) } : null,
      };
    });
  });
  app.post("/messages/:id/retry", async (req) => {
    const [m] = await db.update(messages).set({ enrichmentStatus: "pending" })
      .where(and(eq(messages.id, idParam(req)), inArray(messages.enrichmentStatus, ["failed", "skipped"]))).returning();
    if (!m) throw new HttpError(404, "Nothing to retry");
    await queues.enrich.add("enrich", { messageId: m.id });
    return { ok: true };
  });
  app.delete("/messages/:id", async (req) => {
    const [m] = await db.delete(messages).where(eq(messages.id, idParam(req))).returning();
    if (!m) throw new HttpError(404, "Message not found");
    await dropBlocksAt(db, m.groupId, m.seq);
    await dropPagesAt(db, m.groupId, m.seq);
    await audit(d, req, "message.delete", { id: m.id });
    return { ok: true };
  });

  // Everything the bot wrote for people
  app.get("/answers", async (req) => {
    const { groupId, q, before, kind } = answerQuery.parse(req.query);
    const rows = await db.select({ a: summaries, m: members, group: groups.name, share: { id: pages.id, token: pages.token, expiresAt: pages.expiresAt } }).from(summaries)
      .innerJoin(groups, eq(groups.id, summaries.groupId)).leftJoin(members, eq(members.id, summaries.memberId))
      .leftJoin(pages, and(eq(pages.key, sql`'share-' || ${summaries.id}`), gt(pages.expiresAt, new Date())))
      .where(and(groupId ? eq(summaries.groupId, groupId) : undefined, kind ? eq(summaries.kind, kind) : undefined, before ? lt(summaries.id, before) : undefined,
        q ? or(...[summaries.text, summaries.term, members.customName, members.pushName].map((c) => ilike(c, like(q)))) : undefined))
      .orderBy(desc(summaries.id)).limit(PAGE);
    return rows.map(({ a, m, group, share }) => ({
      id: a.id, kind: a.kind, term: a.term, level: a.level, text: a.text, group, reader: m ? nameOf(m).name : null, createdAt: a.createdAt,
      startSeq: a.startSeq, endSeq: a.endSeq, share: share?.token ? share : null,
    }));
  });
  // A public link to a summary or recap, made from the panel. Asking again gives the same link.
  app.post("/answers/:id/share", async (req) => {
    const id = idParam(req);
    const [row] = await db.select({ a: summaries, settings: groups.settings }).from(summaries).innerJoin(groups, eq(groups.id, summaries.groupId)).where(eq(summaries.id, id));
    if (!row) throw new HttpError(404, "Answer not found");
    const { a } = row;
    if (a.kind === "explain" || a.startSeq === null || a.endSeq === null) throw new HttpError(400, "Only summaries and recaps can be shared");
    const key = shareKey(id);
    await db.delete(pages).where(and(eq(pages.key, key), lt(pages.expiresAt, new Date()))); // an expired one would block the new link
    const note = /^_([^_\n]+)_\n\n/.exec(a.text); // the worker's "this covers the last 24 hours" goes in the page's note box
    await createPage(db, { key, groupId: a.groupId, kind: a.kind, markdown: note ? a.text.slice(note[0].length) : a.text, note: note?.[1] ?? "", messageCount: Math.max(1, a.endSeq - a.startSeq + 1), startSeq: a.startSeq, endSeq: a.endSeq, days: readSettings(row.settings).linkDays });
    const p = await pageByKey(db, key);
    if (!p) throw new HttpError(500, "Couldn't make the link");
    await audit(d, req, "answer.share", { id });
    return { id: p.id, token: p.token, expiresAt: p.expiresAt };
  });

  // Summaries
  app.get("/summaries", async (req) => {
    const { groupId } = page.parse(req.query);
    const [b, p] = await Promise.all([
      db.select({ id: blocks.id, group: groups.name, startSeq: blocks.startSeq, endSeq: blocks.endSeq, text: blocks.summary, createdAt: blocks.createdAt }).from(blocks)
        .innerJoin(groups, eq(groups.id, blocks.groupId)).where(groupId ? eq(blocks.groupId, groupId) : undefined).orderBy(desc(blocks.id)).limit(PAGE),
      db.select({ id: pages.id, token: pages.token, group: groups.name, kind: pages.kind, m: members, createdAt: pages.createdAt, expiresAt: pages.expiresAt }).from(pages)
        .innerJoin(groups, eq(groups.id, pages.groupId)).leftJoin(members, eq(members.id, pages.memberId)).where(and(gte(pages.expiresAt, new Date()), groupId ? eq(pages.groupId, groupId) : undefined)).orderBy(desc(pages.id)).limit(PAGE),
    ]);
    return { blocks: b, pages: p.map(({ m, ...x }) => ({ ...x, reader: m ? nameOf(m).name : null })) };
  });
  // Regenerating means forgetting: the notes are written again the next time someone needs them.
  app.delete("/blocks/:id", async (req) => { await db.delete(blocks).where(eq(blocks.id, idParam(req))); return { ok: true }; });

  app.delete("/pages/:id", async (req) => {
    await db.delete(pages).where(eq(pages.id, idParam(req)));
    await audit(d, req, "page.remove", { id: idParam(req) });
    return { ok: true };
  });

  // Jobs
  app.get("/jobs", async () => Promise.all((["tasks", "enrich", "outbox"] as const).map(async (name) => {
    const q = queueOf(name);
    const [counts, failed] = await Promise.all([q.getJobCounts("waiting", "active", "delayed", "failed"), q.getFailed(0, 29)]);
    return { name, counts, failed: failed.filter(Boolean).map((j) => ({ id: j.id, type: j.name, error: j.failedReason, at: j.finishedOn ?? null })) };
  })));
  app.post("/jobs/:queue/:jobId/:action", async (req) => {
    const p = z.object({ queue: z.string(), jobId: z.string().max(200), action: z.enum(["retry", "remove"]) }).parse(req.params);
    const job = await queueOf(p.queue).getJob(p.jobId);
    if (!job || !(await job.isFailed())) throw new HttpError(404, "That job is gone");
    if (p.action === "retry") await job.retry(); else await job.remove();
    await audit(d, req, `job.${p.action}`, { queue: p.queue, id: p.jobId });
    return { ok: true };
  });

  app.get("/costs", async () => db.select({
    day: sql<string>`to_char(${usage.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`, group: groups.name, kind: usage.kind, calls: count(), cost: sql<number>`sum(${usage.costUsd})::float8`,
  }).from(usage).leftJoin(groups, eq(groups.id, usage.groupId)).where(gte(usage.createdAt, daysAgo(29))).groupBy(sql`1`, groups.name, usage.kind).orderBy(sql`1 desc`));

  // Admins and audit log (owners only)
  const ownerOnly = { preHandler: async (req: { user: { role: string } | null }) => { if (req.user?.role !== "owner") throw new HttpError(403, "Owners only"); } };
  app.get("/admins", ownerOnly, async () => db.select({ id: adminUsers.id, email: adminUsers.email, role: adminUsers.role, invited: sql<boolean>`${adminUsers.passwordHash} is null` }).from(adminUsers).orderBy(adminUsers.id));
  app.post("/admins", ownerOnly, async (req) => {
    const body = z.object({ email: z.string().email().max(200), role: z.enum(["owner", "viewer"]) }).parse(req.body);
    if (!d.mail) throw new HttpError(503, "Email isn't set up, so the invite can't be sent");
    const [user] = await db.insert(adminUsers).values({ email: normalEmail(body.email), role: body.role }).onConflictDoNothing().returning();
    if (!user) throw new HttpError(409, "That person is already an admin");
    const token = await createResetToken(db, user.id, 3 * 24 * 60);
    try {
      await d.mail(user.email, "You're invited to the WhatsApp assistant panel", `Open this link to choose a password. It works once, for 3 days.\n\n${d.cfg.APP_URL}/reset#${token}`);
    } catch (err) {
      await db.delete(adminUsers).where(eq(adminUsers.id, user.id));
      req.log.error({ err }, "invite email failed");
      throw new HttpError(502, "The invite email couldn't be sent");
    }
    await audit(d, req, "admin.invite", body);
    return { ok: true };
  });
  app.delete("/admins/:id", ownerOnly, async (req) => {
    if (idParam(req) === req.user!.id) throw new HttpError(400, "You can't remove yourself");
    const [gone] = await db.delete(adminUsers).where(eq(adminUsers.id, idParam(req))).returning();
    await audit(d, req, "admin.remove", { email: gone?.email });
    return { ok: true };
  });
  app.get("/audit", ownerOnly, async () => db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(100));
}
