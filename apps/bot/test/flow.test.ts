import { eq } from "drizzle-orm";
import { proto, BufferJSON, type WAMessage } from "baileys";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { nameOf, type TaskJob } from "@wa/core";
import { acquireBotLock, adminUsers, blocks, botState, eraseEverything, eraseMember, findMember, groups, members, memberTermsSeen, messages, pages, publicPage, recaps, saveMessage, setMembership, setState, setSubscribed, summaries, upsertGroup, usage, type Group } from "@wa/db";
import { DB_URL, fakeLlm, fresh, log } from "../../../test/helpers.ts";
import { enrich } from "../../worker/src/enrich.ts";
import { localTime, period, recap, tick } from "../../worker/src/recap.ts";
import { explainTerm, summarise } from "../../worker/src/summarise.ts";
import { postgresAuth } from "../src/auth-store.ts";
import { extract } from "../src/extract.ts";
import { handleMessage, handleUpdate, type IngestDeps } from "../src/ingest.ts";

const GROUP = "120363000000000001@g.us";
const BOT = { pn: "9779800000000@s.whatsapp.net", lid: "999000@lid" };
const RAVI = { participant: "111@lid", participantAlt: "9779811114821@s.whatsapp.net" };
const PRIYA = { participant: "222@lid" };

let env: Awaited<ReturnType<typeof fresh>>;
let d: IngestDeps;
let group: Group;
let n = 0;
const cooled = new Set<string>();

const now = () => Math.floor(Date.now() / 1000);
const wa = (from: object, message: WAMessage["message"], o: Partial<WAMessage> & { id?: string; chat?: string } = {}): WAMessage =>
  ({ key: { remoteJid: o.chat ?? GROUP, id: o.id ?? `MSG${++n}`, fromMe: false, ...from }, message, messageTimestamp: now(), pushName: from === RAVI ? "Ravi" : from === PRIYA ? "Priya" : "X", ...o }) as WAMessage;
const say = async (from: object, text: string, o: Parameters<typeof wa>[2] = {}) => { const m = wa(from, { conversation: text }, o); await handleMessage(d, m); return m.key.id!; };
const tagBot = (text: string, quoted?: string) => ({ extendedTextMessage: { text: `@999000 ${text}`, contextInfo: { mentionedJid: [BOT.lid], ...(quoted ? { stanzaId: quoted } : {}) } } });
const tasks = async () => (await env.queues.tasks.getJobs(["waiting", "delayed"])).map((j) => ({ id: j.id!, data: j.data as TaskJob }));
const outbox = async () => (await env.queues.outbox.getJobs(["waiting", "delayed"])).map((j) => ({ ...j.data, delay: j.opts.delay ?? 0 }));
const wdeps = (llm = fakeLlm().llm) => ({ db: env.db, llm, queues: env.queues, log, enrichWaitMs: 0, appUrl: "https://wa.example.com" });

beforeAll(async () => { env = await fresh(); });
afterAll(async () => { await env?.close(); });
beforeEach(async () => {
  for (const t of [botState, pages, messages, blocks, summaries, recaps, usage, members, groups]) await env.db.delete(t);
  for (const q of [env.queues.enrich, env.queues.tasks, env.queues.outbox]) await q.obliterate({ force: true });
  cooled.clear();
  group = await upsertGroup(env.db, GROUP, "Founders");
  [group] = (await env.db.update(groups).set({ status: "active" }).where(eq(groups.id, group.id)).returning()) as [Group];
  d = {
    db: env.db, queues: env.queues, log, me: () => BOT, groupName: async () => "New group", otherId: async () => null,
    cooldown: async (k) => (cooled.has(k) ? false : (cooled.add(k), true)),
  };
});

describe("storing messages", () => {
  it("numbers messages in order, once each, with names and replies", async () => {
    const first = await say(PRIYA, "we should hire an SDR");
    await say(RAVI, "x", { id: first }); // the same id again
    await handleMessage(d, wa(RAVI, { extendedTextMessage: { text: "too early", contextInfo: { stanzaId: first } } }));
    const rows = await env.db.select().from(messages).orderBy(messages.seq);
    expect(rows.map((r) => [r.seq, r.text, r.replyToWaId])).toEqual([[1, "we should hire an SDR", null], [2, "too early", first]]);
  });
  it("keeps sequence numbers gap-free under concurrency", async () => {
    await Promise.all(Array.from({ length: 30 }, (_, i) => saveMessage(env.db, { groupId: group.id, waId: `c${i % 25}`, type: "text", text: "x", sentAt: new Date() })));
    const seqs = (await env.db.select().from(messages)).map((r) => r.seq).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  });
  it("stores nothing from a group that isn't approved", async () => {
    await say(RAVI, "secret", { chat: "999@g.us" });
    expect(await env.db.select().from(messages)).toHaveLength(0);
    expect((await env.db.select().from(groups).where(eq(groups.jid, "999@g.us")))[0]).toMatchObject({ status: "pending", name: "New group" });
  });
  it("replaces mentions with names", async () => {
    await say(PRIYA, "hi");
    await handleMessage(d, wa(RAVI, { extendedTextMessage: { text: "ask @222 about it", contextInfo: { mentionedJid: ["222@lid"] } } }));
    expect((await env.db.select().from(messages).where(eq(messages.seq, 2)))[0]!.text).toBe("ask @Priya about it");
  });
  it("applies edits by the author only, hides deletions, and drops stale notes", async () => {
    const id = await say(RAVI, "old");
    await env.db.insert(blocks).values({ groupId: group.id, startSeq: 1, endSeq: 50, summary: "s" });
    const edit = (from: object, text: string) => handleUpdate(d, { key: { remoteJid: GROUP, id, ...from }, update: { message: { editedMessage: { message: { conversation: text } } } } }, 1);
    await edit(PRIYA, "hacked");
    expect((await env.db.select().from(messages))[0]!.text).toBe("old");
    await edit(RAVI, "new");
    expect((await env.db.select().from(messages))[0]).toMatchObject({ text: "new", edited: true });
    expect(await env.db.select().from(blocks)).toHaveLength(0);
    await handleUpdate(d, { key: { remoteJid: GROUP, id }, update: { messageStubType: 1 } }, 1);
    expect((await env.db.select().from(messages))[0]!.deleted).toBe(true);
  });
  it("ignores reactions, protocol messages and view-once photos", () => {
    expect(extract({ reactionMessage: { text: "👍" } })).toBeNull();
    expect(extract({ protocolMessage: { type: 0 } })).toBeNull();
    expect(extract({ viewOnceMessageV2: { message: { imageMessage: { caption: "x" } } } })).toBeNull();
    expect(extract({ imageMessage: { caption: "x", viewOnce: true } })).toBeNull();
    expect(extract({ ephemeralMessage: { message: { conversation: "disappearing" } } })).toMatchObject({ text: "disappearing" });
  });
});

describe("identity", () => {
  it("merges a person seen first by LID and then by phone", async () => {
    await handleMessage(d, wa({ participant: "333@lid" }, { conversation: "a" }));
    await handleMessage(d, wa({ participant: "9779833330000@s.whatsapp.net" }, { conversation: "b" }));
    expect(await env.db.select().from(members)).toHaveLength(2);
    await handleMessage(d, wa({ participant: "333@lid", participantAlt: "9779833330000@s.whatsapp.net" }, { conversation: "c" }));
    expect(await env.db.select().from(members)).toHaveLength(1);
    expect(new Set((await env.db.select().from(messages)).map((m) => m.memberId)).size).toBe(1);
  });
});

describe("explain", () => {
  it("summarises from the quoted message at the reader's level and DMs the asker", async () => {
    const ids: string[] = [];
    for (const t of ["one", "two", "three", "four"]) ids.push(await say(PRIYA, t));
    await handleMessage(d, wa(RAVI, tagBot("explain", ids[1])));
    const [job] = await tasks();
    expect(job!.data).toMatchObject({ type: "summarise", to: 4, range: { kind: "reply", waId: ids[1] } });
    const { llm, calls } = fakeLlm();
    await summarise(wdeps(llm), job!.data as never, job!.id);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.user).toContain("three");
    expect(calls[0]!.user).not.toContain("two");
    expect(calls[0]!.user).not.toContain("explain"); // the command itself
    const [dm] = await outbox();
    expect(dm).toMatchObject({ jid: RAVI.participantAlt });
    expect(dm!.text).toBe("*Founders* · 2 messages\n\n*Ravi* said ship it");
    expect((await env.db.select().from(memberTermsSeen))[0]!.term).toBe("cac");
    await summarise(wdeps(llm), job!.data as never, job!.id); // a retried job
    expect(await outbox()).toHaveLength(1);
  });
  it("falls back to 24 hours, and says when there's nothing new", async () => {
    const last = await say(PRIYA, "hello");
    const base = { type: "summarise" as const, groupId: group.id, memberId: (await findMember(env.db, { lid: "222@lid" }))!.id, to: 1 };
    await summarise(wdeps(), { ...base, range: { kind: "reply", waId: "unknown" } }, "a");
    await summarise(wdeps(), { ...base, range: { kind: "reply", waId: last } }, "b");
    const texts = (await outbox()).map((o) => o.text).sort();
    expect(texts.some((t) => t.includes("last 24 hours"))).toBe(true);
    expect(texts.some((t) => t.includes("all caught up"))).toBe(true);
  });
  it("caches block notes and reuses them", async () => {
    await env.db.update(groups).set({ settings: { blockSize: 20 } }).where(eq(groups.id, group.id));
    for (let i = 1; i <= 70; i++) await say(PRIYA, `m${i}`);
    const job = { type: "summarise" as const, groupId: group.id, memberId: (await findMember(env.db, { lid: "222@lid" }))!.id, to: 70, range: { kind: "count" as const, count: 60 } };
    const a = fakeLlm();
    await summarise(wdeps(a.llm), job, "a");
    expect(a.calls.map((c) => c.method)).toEqual(["text", "text", "summary"]); // 21-40, 41-60
    const b = fakeLlm();
    await summarise(wdeps(b.llm), job, "b");
    expect(b.calls.map((c) => c.method)).toEqual(["summary"]);
  });
  it("keeps explanations for the admins", async () => {
    await say(PRIYA, "hi");
    await handleMessage(d, wa(PRIYA, tagBot("what is ROI, explain please")));
    const [job] = await tasks();
    await explainTerm(wdeps(), job!.data as never, job!.id);
    expect((await env.db.select().from(summaries))[0]).toMatchObject({ kind: "explain", term: "ROI", startSeq: null });
    expect(await outbox()).toHaveLength(1);
  });
  it("stops at the monthly budget", async () => {
    await say(PRIYA, "x");
    await env.db.update(groups).set({ settings: { dailyBudgetUsd: 100, monthlyBudgetUsd: 2 } }).where(eq(groups.id, group.id));
    await env.db.insert(usage).values({ groupId: group.id, kind: "text", costUsd: 3 });
    const { llm, calls } = fakeLlm();
    await summarise(wdeps(llm), { type: "summarise", groupId: group.id, memberId: (await findMember(env.db, { lid: "222@lid" }))!.id, to: 1, range: { kind: "count", count: 5 } }, "m");
    expect(calls).toHaveLength(0);
    expect((await outbox())[0]!.text).toContain("this month");
  });
  it("stops at the daily budget, and limits repeat requests", async () => {
    await say(PRIYA, "x");
    await env.db.insert(usage).values({ groupId: group.id, kind: "text", costUsd: 5 });
    const { llm, calls } = fakeLlm();
    await summarise(wdeps(llm), { type: "summarise", groupId: group.id, memberId: (await findMember(env.db, { lid: "222@lid" }))!.id, to: 1, range: { kind: "count", count: 5 } }, "a");
    expect(calls).toHaveLength(0);
    await handleMessage(d, wa(RAVI, tagBot("explain")));
    await handleMessage(d, wa(RAVI, tagBot("explain")));
    expect(await tasks()).toHaveLength(1);
  });
  it("doesn't run commands that arrive late", async () => {
    await handleMessage(d, wa(RAVI, tagBot("explain"), { messageTimestamp: now() - 3600 }));
    expect(await tasks()).toHaveLength(0);
  });
});

describe("DMs", () => {
  const dm = (text: string, from = { remoteJidAlt: RAVI.participantAlt }) => handleMessage(d, { key: { remoteJid: RAVI.participant, id: `DM${++n}`, fromMe: false, ...from }, message: { conversation: text }, messageTimestamp: now() } as WAMessage);
  it("ignores strangers and people who left", async () => {
    await dm("/summarise 100");
    expect(await env.db.select().from(members)).toHaveLength(0);
    await say(RAVI, "hi");
    await setMembership(env.db, group.id, (await findMember(env.db, { lid: RAVI.participant }))!.id, false);
    await dm("/summarise 100");
    expect(await tasks()).toHaveLength(0);
    expect(await outbox()).toHaveLength(0);
  });
  it("changes level, length and name", async () => {
    await say(RAVI, "hi");
    for (const t of ["/level beginner", "/short", "/name Ravi K", "/subscribe"]) await dm(t);
    expect(await findMember(env.db, { pn: RAVI.participantAlt })).toMatchObject({ level: "beginner", summaryLength: "short", customName: "Ravi K" });
    expect(await outbox()).toHaveLength(4);
  });
});

describe("media", () => {
  const voice = { audioMessage: { mediaKey: Buffer.from("k"), directPath: "/v/x", mimetype: "audio/ogg; codecs=opus", seconds: 40, fileLength: 1000, ptt: true } };
  it("transcribes a voice note, then forgets the download key", async () => {
    await handleMessage(d, wa(RAVI, voice as never));
    const [job] = await env.queues.enrich.getJobs(["waiting"]);
    await enrich(wdeps(), job!.data.messageId, async () => Buffer.from("audio"));
    expect((await env.db.select().from(messages))[0]).toMatchObject({ enrichedText: "[Voice note, 40s] move the launch", enrichmentStatus: "done", media: null });
  });
  it("respects toggles and caps", async () => {
    await handleMessage(d, wa(RAVI, { audioMessage: { ...voice.audioMessage, seconds: 9999 } } as never));
    await handleMessage(d, wa(RAVI, { videoMessage: { mediaKey: Buffer.from("k"), seconds: 5 } } as never));
    expect(await env.queues.enrich.count()).toBe(0);
    expect((await env.db.select().from(messages)).map((m) => m.enrichmentStatus)).toEqual(["skipped", "skipped"]);
  });
  it("reads a link once and labels what it couldn't read", async () => {
    let reads = 0;
    const read = async () => { reads++; return { status: "partial" as const, title: "Title", text: "" }; };
    for (let i = 0; i < 2; i++) await say(RAVI, "look https://example.com/a");
    for (const m of await env.db.select().from(messages)) await enrich(wdeps(), m.id, undefined, read);
    expect(reads).toBe(1);
    expect((await env.db.select().from(messages))[1]!.enrichedText).toBe("[Link, only the preview was available: Title]");
  });
});

describe("recap", () => {
  it("makes one version per level and staggers the DMs", async () => {
    await env.db.delete(recaps);
    await env.db.update(groups).set({ settings: { recapMinMessages: 0 } }).where(eq(groups.id, group.id));
    for (let i = 0; i < 6; i++) {
      await handleMessage(d, wa({ participant: `50${i}@lid` }, { conversation: `hello ${i}` }, { pushName: `P${i}` }));
      const m = (await findMember(env.db, { lid: `50${i}@lid` }))!;
      await env.db.update(members).set({ level: i < 3 ? "beginner" : "expert" }).where(eq(members.id, m.id));
      if (i < 5) await setSubscribed(env.db, m.id, [group.id], true);
    }
    const { llm, calls } = fakeLlm();
    const job = { type: "recap" as const, groupId: group.id, day: "2026-12-08" };
    await recap(wdeps(llm), job);
    await recap(wdeps(llm), job); // retried
    expect(calls).toHaveLength(2);
    const sent = await outbox();
    expect(sent).toHaveLength(5);
    const times = sent.map((s) => s.delay).sort((a, b) => a - b);
    for (let i = 1; i < 5; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThan(19_000);
  });
  it("sends an extra recap without replacing the day's own", async () => {
    await env.db.update(groups).set({ settings: { recapDelivery: "group", recapMinMessages: 0 } }).where(eq(groups.id, group.id));
    await say(RAVI, "hi");
    const job = { type: "recap" as const, groupId: group.id, day: "2026-12-08", runId: "now1" };
    await recap(wdeps(), job);
    await recap(wdeps(), job); // retried
    expect(await outbox()).toHaveLength(1);
    expect(await env.db.select().from(recaps)).toHaveLength(0);
    await recap(wdeps(), { type: "recap", groupId: group.id, day: "2026-12-08" });
    expect(await outbox()).toHaveLength(2);
    expect((await env.db.select().from(summaries)).every((s) => s.kind === "recap")).toBe(true);
  });
  it("only runs on the chosen days", async () => {
    const at = new Date("2026-12-08T15:20:00Z"); // a Tuesday, 21:05 in Kathmandu
    for (const [days, n] of [[[1, 3], 0], [[2], 1]] as const) {
      await env.db.update(groups).set({ settings: { recapEnabled: true, recapDays: [...days] } }).where(eq(groups.id, group.id));
      await tick(wdeps(), at);
      expect(await tasks()).toHaveLength(n);
    }
  });
  it("runs at the group's local time, once", async () => {
    await env.db.update(groups).set({ settings: { recapEnabled: true, recapTime: "21:00", timezone: "Asia/Kathmandu" } }).where(eq(groups.id, group.id));
    expect(localTime(new Date("2026-12-08T15:20:00Z"), "Asia/Kathmandu")).toEqual({ day: "2026-12-08", minutes: 21 * 60 + 5 });
    await tick(wdeps(), new Date("2026-12-08T15:10:00Z"));
    expect(await tasks()).toHaveLength(0);
    for (let i = 0; i < 3; i++) await tick(wdeps(), new Date("2026-12-08T15:20:30Z"));
    const queued = await tasks();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.data).toMatchObject({ day: "2026-12-08", until: "2026-12-08T15:15:00.000Z" }); // when it was due, 21:00 there
  });
  const at = (iso: string, text: string) => saveMessage(env.db, { groupId: group.id, waId: `w${++n}`, type: "text", text, sentAt: new Date(iso) });
  it("covers the hours before it was due, even when it runs late", async () => {
    await env.db.update(groups).set({ settings: { recapHours: 27, recapMinMessages: 0, timezone: "Asia/Kathmandu", recapDelivery: "group" } }).where(eq(groups.id, group.id));
    await at("2026-12-08T18:00:00Z", "before the window"); // 23:45 on the 8th, there
    await at("2026-12-08T18:20:00Z", "first of the day"); // 00:05 on the 9th
    await at("2026-12-09T21:10:00Z", "last of the day"); // 02:55 on the 10th
    await at("2026-12-09T21:20:00Z", "after it was due"); // 03:05 on the 10th
    const { llm, calls } = fakeLlm();
    await recap(wdeps(llm), { type: "recap", groupId: group.id, day: "2026-12-10", until: "2026-12-09T21:15:00.000Z" }); // 03:00 on the 10th
    expect(calls[0]!.user).toContain("first of the day");
    expect(calls[0]!.user).toContain("last of the day");
    expect(calls[0]!.user).not.toContain("before the window");
    expect(calls[0]!.user).not.toContain("after it was due");
    const [saved] = await env.db.select().from(summaries);
    expect(saved).toMatchObject({ startSeq: 2, endSeq: 3 });
    expect(saved!.text).toMatch(/^_Covers Wed 9 Dec, 12:00 AM to Thu 10 Dec, 3:00 AM\._\n\n/);
  });
  it("skips a quiet day, unless asked for one", async () => {
    await env.db.update(groups).set({ settings: { recapDelivery: "group" } }).where(eq(groups.id, group.id));
    for (let i = 0; i < 3; i++) await say(RAVI, `hi ${i}`);
    const { llm, calls } = fakeLlm();
    await recap(wdeps(llm), { type: "recap", groupId: group.id, day: "2026-12-08" });
    expect(calls).toHaveLength(0);
    expect(await env.db.select().from(summaries)).toHaveLength(0);
    await recap(wdeps(llm), { type: "recap", groupId: group.id, day: "2026-12-08", runId: "now1" });
    expect(await env.db.select().from(summaries)).toHaveLength(1);
  });
  it("covers only the latest messages on a very busy day", async () => {
    await env.db.update(groups).set({ settings: { maxMessages: 50, recapMinMessages: 0, recapDelivery: "group" } }).where(eq(groups.id, group.id));
    for (let i = 0; i < 60; i++) await at(new Date(Date.now() - (60 - i) * 1000).toISOString(), `m${i}`);
    await recap(wdeps(), { type: "recap", groupId: group.id, day: "2026-12-08" });
    const [saved] = await env.db.select().from(summaries);
    expect(saved).toMatchObject({ startSeq: 11, endSeq: 60 });
    expect(saved!.text).toContain("covers the latest 50 messages");
  });
  it("names the period it covers in the group's time", () => {
    expect(period(new Date("2026-12-08T18:15:00Z"), new Date("2026-12-09T21:15:00Z"), "Asia/Kathmandu")).toBe("Wed 9 Dec, 12:00 AM to Thu 10 Dec, 3:00 AM");
  });
});

describe("summary links", () => {
  const settings = (v: Record<string, unknown>) => env.db.update(groups).set({ settings: v }).where(eq(groups.id, group.id));
  const ask = async () => { const id = await say(PRIYA, "start"); await say(PRIYA, "news"); await handleMessage(d, wa(RAVI, tagBot("explain", id))); return (await tasks())[0]!; };
  it("DMs a teaser and a link instead of the text", async () => {
    await settings({ summaryFormat: "link" });
    const job = await ask();
    const { llm, calls } = fakeLlm();
    await summarise(wdeps(llm), job.data as never, job.id);
    await summarise(wdeps(llm), job.data as never, job.id); // retried
    expect(calls[0]!.system).toContain("Write Markdown");
    const [page, ...extra] = await env.db.select().from(pages);
    expect(extra).toHaveLength(0);
    expect(page!.token).toMatch(/^[\w-]{24}$/);
    const sent = await outbox();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ jid: RAVI.participantAlt, text: `*Founders*\nShip it on Friday\n\nRead it here (1 message):\nhttps://wa.example.com/s/${page!.token}` });
    expect(await publicPage(env.db, page!.token)).toMatchObject({ group: "Founders", markdown: "**Ravi** said ship it" });
  });
  it("can post the link in the group, tagging the asker, but answers DMs by DM", async () => {
    await settings({ summaryFormat: "link", linkPlace: "group" });
    const job = await ask();
    await summarise(wdeps(), job.data as never, "g1");
    await summarise(wdeps(), { ...job.data, inGroup: false } as never, "g2");
    const sent = await outbox();
    expect(sent.find((s) => s.jid === GROUP)).toMatchObject({ mentions: ["111@lid"], text: expect.stringContaining("@111 your summary") });
    expect(sent.find((s) => s.jid !== GROUP)!.jid).toBe(RAVI.participantAlt);
  });
  it("never posts full text in the group", async () => {
    await settings({ linkPlace: "group" });
    const job = await ask();
    await summarise(wdeps(), job.data as never, job.id);
    expect((await outbox()).map((s) => s.jid)).toEqual([RAVI.participantAlt]);
  });
  it("shares one recap page per level, and stops working when it expires", async () => {
    await settings({ recapFormat: "link", recapMinMessages: 0 });
    for (const p of [RAVI, PRIYA]) { await say(p, "hi"); await setSubscribed(env.db, (await findMember(env.db, { lid: p.participant }))!.id, [group.id], true); }
    const { llm, calls } = fakeLlm();
    for (let i = 0; i < 2; i++) await recap(wdeps(llm), { type: "recap", groupId: group.id, day: "2026-12-08" });
    expect(calls).toHaveLength(1);
    const [page] = await env.db.select().from(pages);
    const sent = await outbox();
    expect(sent).toHaveLength(2);
    for (const s of sent) expect(s.text).toContain(`/s/${page!.token}`);
    await env.db.update(pages).set({ expiresAt: new Date(0) });
    expect(await publicPage(env.db, page!.token)).toBeUndefined();
    await tick(wdeps());
    expect(await env.db.select().from(pages)).toHaveLength(0);
  });
  it("is removed when someone quoted in it is erased", async () => {
    await settings({ summaryFormat: "link" });
    const job = await ask();
    await summarise(wdeps(), job.data as never, job.id);
    await eraseMember(env.db, (await findMember(env.db, { lid: PRIYA.participant }))!.id);
    expect(await env.db.select().from(pages)).toHaveLength(0);
  });
});

describe("only me mode", () => {
  const ME = { participant: BOT.lid, fromMe: true };
  beforeEach(() => setState(env.db, "private", true));
  it("saves messages, the owner's too, and answers nobody", async () => {
    await say(RAVI, "hi");
    await say(RAVI, "/summarise 10");
    await handleMessage(d, wa(RAVI, tagBot("explain")));
    await say(ME, "my own message", { pushName: "Asha" });
    await handleMessage(d, wa(RAVI, tagBot("what do you think?")));
    await handleMessage(d, { key: { remoteJid: RAVI.participant, remoteJidAlt: RAVI.participantAlt, id: "DM", fromMe: false }, message: { conversation: "/help" }, messageTimestamp: now() } as WAMessage);
    await handleMessage(d, { key: { remoteJid: RAVI.participant, id: "DM2", fromMe: true }, message: { conversation: "private chat" }, messageTimestamp: now() } as WAMessage);
    const rows = await env.db.select().from(messages).orderBy(messages.seq);
    expect(rows.map((r) => r.text)).toEqual(["hi", "/summarise 10", "@you explain", "my own message", "@Asha what do you think?"]);
    expect(rows.every((r) => !r.isCommand)).toBe(true);
    expect(await tasks()).toHaveLength(0);
    expect(await outbox()).toHaveLength(0);
  });
  it("ignores its own messages when it's off", async () => {
    await setState(env.db, "private", false);
    await say(ME, "sent by the bot");
    expect(await env.db.select().from(messages)).toHaveLength(0);
  });
  it("drops a request made just before it was turned on", async () => {
    await say(PRIYA, "x");
    const { llm, calls } = fakeLlm();
    const memberId = (await findMember(env.db, { lid: "222@lid" }))!.id;
    await summarise(wdeps(llm), { type: "summarise", groupId: group.id, memberId, to: 1, range: { kind: "count", count: 5 } }, "a");
    await explainTerm(wdeps(llm), { type: "explain", groupId: group.id, memberId, term: "ROI" }, "b");
    expect(calls).toHaveLength(0);
    expect(await outbox()).toHaveLength(0);
  });
  it("answers the panel without sending anything", async () => {
    await say(PRIYA, "x");
    const panel = { groupId: group.id, memberId: null, level: "expert" as const, length: "short" as const };
    const a = await summarise(wdeps(), { ...panel, type: "summarise", to: 1, range: { kind: "count", count: 5 } }, "a");
    const b = await explainTerm(wdeps(), { ...panel, type: "explain", term: "ROI" }, "b");
    const rows = await env.db.select().from(summaries).orderBy(summaries.id);
    expect(rows.map((r) => [r.kind, r.memberId, r.level])).toEqual([["summary", null, "expert"], ["explain", null, "expert"]]);
    expect([a, b]).toEqual(rows.map((r) => ({ answerId: r.id })));
    expect(await summarise(wdeps(), { ...panel, type: "summarise", to: 1, range: { kind: "count", count: 0 } }, "c")).toMatchObject({ message: expect.stringContaining("caught up") });
    expect(await outbox()).toHaveLength(0);
    expect(await env.db.select().from(pages)).toHaveLength(0);
  });
  it("keeps the daily recap in the panel, once", async () => {
    for (const delivery of ["dm", "group"]) {
      await env.db.delete(recaps); await env.db.delete(summaries);
      await env.db.update(groups).set({ settings: { recapDelivery: delivery, recapFormat: "link", recapMinMessages: 0 } }).where(eq(groups.id, group.id));
      await say(RAVI, "hi");
      await setSubscribed(env.db, (await findMember(env.db, { lid: RAVI.participant }))!.id, [group.id], true);
      for (let i = 0; i < 2; i++) await recap(wdeps(), { type: "recap", groupId: group.id, day: "2026-12-08" });
      expect(await env.db.select().from(summaries)).toMatchObject([{ kind: "recap", memberId: null }]);
    }
    expect(await outbox()).toHaveLength(0);
    expect(await env.db.select().from(pages)).toHaveLength(0);
  });
});

describe("usernames", () => {
  it("stand in for a missing name, and stay when a later message has none", async () => {
    await handleMessage(d, { key: { remoteJid: GROUP, participant: "777@lid", participantUsername: "ravi_k", id: "U1", fromMe: false }, message: { conversation: "hi" }, messageTimestamp: now() } as WAMessage);
    await handleMessage(d, { key: { remoteJid: GROUP, participant: "777@lid", id: "U2", fromMe: false }, message: { conversation: "yo" }, messageTimestamp: now() } as WAMessage);
    const m = (await findMember(env.db, { lid: "777@lid" }))!;
    expect([m.username, nameOf(m).name]).toEqual(["ravi_k", "@ravi_k"]);
    expect(nameOf({ ...m, pushName: "Ravi" }).name).toBe("Ravi");
  });
});

describe("safety", () => {
  it("deletes everything but logins, the WhatsApp account and the mode", async () => {
    await say(RAVI, "private");
    await (await postgresAuth(env.db)).saveCreds();
    await setState(env.db, "private", true);
    await env.db.insert(adminUsers).values({ email: "keep@x.com" });
    await env.queues.tasks.add("tick", { type: "tick" });
    await env.queues.tasks.add("recap", { type: "recap", groupId: group.id, day: "2026-12-08" });
    await env.queues.send("x@s.whatsapp.net", "secret", { delay: 60_000 });
    await env.queues.clear();
    await eraseEverything(env.db);
    for (const t of [groups, members, messages, usage]) expect(await env.db.select().from(t)).toHaveLength(0);
    expect(await env.db.select().from(adminUsers)).toHaveLength(1);
    expect((await postgresAuth(env.db)).state.creds.noiseKey).toBeDefined();
    expect(await env.db.select().from(botState)).toHaveLength(1);
    expect((await tasks()).map((t) => t.data.type)).toEqual(["tick"]);
    expect(await outbox()).toHaveLength(0);
    expect((await upsertGroup(env.db, GROUP, "Founders")).id).toBeGreaterThan(group.id); // ids aren't reused
  });
  it("erases a person and anything that may quote them", async () => {
    await say(RAVI, "private"); await say(PRIYA, "other");
    await env.db.insert(blocks).values({ groupId: group.id, startSeq: 1, endSeq: 50, summary: "Ravi said private" });
    await eraseMember(env.db, (await findMember(env.db, { lid: RAVI.participant }))!.id);
    expect((await env.db.select().from(messages)).map((m) => m.text)).toEqual(["other"]);
    expect(await env.db.select().from(blocks)).toHaveLength(0);
  });
  it("lets only one bot run", async () => {
    const release = await acquireBotLock(DB_URL, () => {}, () => {});
    let waited = 0;
    const second = acquireBotLock(DB_URL, () => { waited++; }, () => {});
    await new Promise((r) => setTimeout(r, 500));
    expect(waited).toBe(1);
    await release();
    await (await second)();
  });
  it("keeps the WhatsApp session in Postgres", async () => {
    const a = await postgresAuth(env.db);
    await a.saveCreds();
    const key = proto.Message.AppStateSyncKeyData.fromObject({ keyData: Buffer.from("abc") });
    await a.state.keys.set({ session: { x: Buffer.from([1, 2, 3]) }, "app-state-sync-key": { k: key }, "lid-mapping": { l: "123" } });
    const b = await postgresAuth(env.db);
    expect(JSON.stringify(b.state.creds, BufferJSON.replacer)).toBe(JSON.stringify(a.state.creds, BufferJSON.replacer));
    expect(Buffer.from((await b.state.keys.get("session", ["x"])).x!)).toEqual(Buffer.from([1, 2, 3]));
    expect(Buffer.from((await b.state.keys.get("app-state-sync-key", ["k"])).k!.keyData!).toString()).toBe("abc");
    await b.state.keys.set({ session: { x: null } });
    expect(await b.state.keys.get("session", ["x"])).toEqual({});
  });
});
