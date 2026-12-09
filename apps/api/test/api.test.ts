import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { redisConnection, type Config } from "@wa/core";
import { adminUsers, createPage, getState, groups, members, saveMessage, setMembership, resolveMember, setState, summaries, upsertGroup } from "@wa/db";
import { eq, inArray } from "drizzle-orm";
import { fresh, log, REDIS_URL } from "../../../test/helpers.ts";
import { buildApp } from "../src/app.ts";
import { hashPassword } from "../src/auth.ts";

const APP_URL = "https://wa.example.com";
const PASSWORD = "correct horse battery";
let env: Awaited<ReturnType<typeof fresh>>;
let app: Awaited<ReturnType<typeof buildApp>>;
let redis: Redis;
let groupId: number;
let memberId: number;
const mails: { to: string; text: string }[] = [];
let ip = 1;

const call = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, o: { cookie?: string; body?: unknown; origin?: string | null; ip?: string } = {}) =>
  app.inject({ method, url: `/v1${url}`, remoteAddress: "10.0.0.1",
    headers: { "x-forwarded-for": o.ip ?? `203.0.113.${ip++}`, ...(o.origin === null ? {} : { origin: o.origin ?? APP_URL }), ...(o.cookie ? { cookie: o.cookie } : {}) },
    ...(o.body ? { payload: o.body as object } : {}) });
const login = async (email: string, password = PASSWORD) => {
  const r = await call("POST", "/auth/login", { body: { email, password } });
  return r.statusCode === 200 ? String(r.headers["set-cookie"]).split(";")[0]! : "";
};

beforeAll(async () => {
  env = await fresh();
  redis = new Redis(redisConnection(REDIS_URL));
  await redis.flushdb();
  const cfg = { NODE_ENV: "production", APP_URL, TRUST_PROXY_HOPS: 1 } as Config;
  app = await buildApp({ cfg, db: env.db, queues: env.queues, redis, log, mail: async (to, _s, text) => { mails.push({ to, text }); } });
  const passwordHash = await hashPassword(PASSWORD);
  await env.db.insert(adminUsers).values([{ email: "owner@x.com", passwordHash, role: "owner" }, { email: "viewer@x.com", passwordHash, role: "viewer" }]);
  groupId = (await upsertGroup(env.db, "1@g.us", "Founders")).id;
  memberId = (await resolveMember(env.db, { lid: "1@lid", pn: "9779811114821@s.whatsapp.net", pushName: "Ravi" })).id;
  await setMembership(env.db, groupId, memberId, true);
  await saveMessage(env.db, { groupId, waId: "a", memberId, type: "text", text: "100% sure", sentAt: new Date() });
  await saveMessage(env.db, { groupId, waId: "b", memberId, type: "text", text: "nope", replyToWaId: "a", sentAt: new Date() });
});
afterAll(async () => { await app?.close(); redis?.disconnect(); await env?.close(); });

describe("access", () => {
  it("needs a login for everything but health", async () => {
    for (const u of ["/overview", "/groups", "/members", "/messages", "/messages/types", "/answers", "/summaries", "/jobs", "/costs", "/admins", "/audit", "/mode", `/ask/ask-${"0".repeat(36)}`]) expect((await call("GET", u)).statusCode, u).toBe(401);
    expect((await call("GET", "/overview", { cookie: "__Host-wa_sid=guess" })).statusCode).toBe(401);
    expect((await call("GET", "/health/ready")).json()).toEqual({ database: "ok", redis: "ok" });
  });
  it("sets a locked-down cookie", async () => {
    const r = await call("POST", "/auth/login", { body: { email: "OWNER@x.com", password: PASSWORD } });
    const c = String(r.headers["set-cookie"]);
    for (const f of ["__Host-wa_sid=", "HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) expect(c).toContain(f);
    expect(c).not.toContain("Domain");
  });
  it("refuses writes from other sites", async () => {
    const cookie = await login("owner@x.com");
    for (const origin of ["https://evil.com", `${APP_URL}.evil.com`, null]) expect((await call("POST", "/bot/reconnect", { cookie, origin })).statusCode).toBe(403);
    expect((await call("POST", "/bot/reconnect", { cookie })).statusCode).toBe(200);
    expect(await getState(env.db, "request")).toMatchObject({ value: "reconnect" });
  });
  it("lets viewers look but not touch", async () => {
    const cookie = await login("viewer@x.com");
    expect((await call("GET", "/groups", { cookie })).statusCode).toBe(200);
    expect((await call("PATCH", `/groups/${groupId}`, { cookie, body: { status: "active" } })).statusCode).toBe(403);
    expect((await call("GET", "/admins", { cookie })).statusCode).toBe(403);
    await setState(env.db, "status", { connection: "qr", qr: "secret", since: "" });
    const o = (await call("GET", "/overview", { cookie })).json();
    expect(o.qr).toBeNull();
    expect(JSON.stringify(o)).not.toContain("secret");
  });
  it("ends the session on logout", async () => {
    const cookie = await login("owner@x.com");
    await call("POST", "/auth/logout", { cookie });
    expect((await call("GET", "/overview", { cookie })).statusCode).toBe(401);
  });
  it("limits guessing per IP, and per account across IPs", async () => {
    const guess = (o: { ip?: string; email?: string }) => call("POST", "/auth/login", { ip: o.ip, body: { email: o.email ?? "nobody@x.com", password: "wrong" } } as never);
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await guess({ ip: "198.51.100.9", email: `n${i}@x.com` })).statusCode);
    expect(codes.filter((c) => c === 429).length).toBe(2);
    const spread: number[] = [];
    for (let i = 0; i < 22; i++) spread.push((await guess({})).statusCode);
    expect(spread.at(-1)).toBe(429);
  });
});

describe("password reset", () => {
  it("says the same thing either way, works once, and signs out everywhere", async () => {
    const cookie = await login("owner@x.com");
    const a = await call("POST", "/auth/forgot", { body: { email: "owner@x.com" } });
    const b = await call("POST", "/auth/forgot", { body: { email: "nobody@y.com" } });
    expect(a.body).toBe(b.body);
    await expect.poll(() => mails.length).toBe(1);
    const token = mails[0]!.text.match(/reset#(\S+)/)![1]!;
    expect((await call("POST", "/auth/reset", { body: { token, password: "short" } })).statusCode).toBe(400);
    expect((await call("POST", "/auth/reset", { body: { token, password: "a brand new password" } })).statusCode).toBe(200);
    expect((await call("POST", "/auth/reset", { body: { token, password: "another new password" } })).statusCode).toBe(400);
    expect((await call("GET", "/overview", { cookie })).statusCode).toBe(401);
    expect(await login("owner@x.com")).toBe("");
    await env.db.update(adminUsers).set({ passwordHash: await hashPassword(PASSWORD) }).where(eq(adminUsers.email, "owner@x.com"));
  });
});

describe("panel", () => {
  let cookie: string;
  beforeAll(async () => { cookie = await login("owner@x.com"); });
  it("opens every screen", async () => {
    for (const u of ["/overview", "/groups", `/groups/${groupId}`, "/members", `/members/${memberId}/names`, "/messages", "/summaries", "/jobs", "/costs", "/admins", "/audit"]) {
      const r = await call("GET", u, { cookie });
      expect(r.statusCode, `${u} ${r.body}`).toBe(200);
    }
    const o = (await call("GET", "/overview", { cookie })).json();
    expect(o).toMatchObject({ messagesToday: 2 });
    expect(o.days).toHaveLength(14);
    expect(o.days.at(-1).messages).toBe(2);
    expect(o.qr).toMatch(/^data:image\/png/);
  });
  it("approves a group and validates its settings", async () => {
    expect((await call("PATCH", `/groups/${groupId}`, { cookie, body: { status: "active", settings: { language: "Nepali" } } })).statusCode).toBe(200);
    expect((await env.db.select().from(groups))[0]).toMatchObject({ status: "active", settings: { language: "Nepali", blockSize: 50 } });
    expect(await getState(env.db, "request")).toMatchObject({ value: "sync" });
    for (const bad of [{ blockSize: 1 }, { timezone: "Mars" }, { recapTime: "25:00" }, { minGapSeconds: 500, maxGapSeconds: 10 }]) expect((await call("PATCH", `/groups/${groupId}`, { cookie, body: { settings: bad } })).statusCode).toBe(400);
    expect((await call("GET", "/groups", { cookie })).json()[0]).toMatchObject({ members: 1 });
  });
  it("searches messages literally and shows replies", async () => {
    expect((await call("GET", "/messages?q=100%25", { cookie })).json()).toHaveLength(1);
    expect((await call("GET", "/messages?q=%25", { cookie })).json()).toHaveLength(1);
    expect((await call("GET", "/messages", { cookie })).json()[0]).toMatchObject({ sender: "Ravi", replyTo: { seq: 1 } });
  });
  it("filters and sorts messages by type", async () => {
    const add = (waId: string, o: object) => saveMessage(env.db, { groupId, waId, memberId, type: "text", text: "", sentAt: new Date(0), ...o });
    await add("v", { type: "voice" }); await add("l", { text: "see https://a.co" }); await add("c", { text: "/help", isCommand: true });
    const get = async (qs: string) => ((await call("GET", `/messages${qs}`, { cookie })).json() as { type: string; seq: number }[]);
    expect((await get("?type=voice")).map((m) => m.type)).toEqual(["voice"]);
    expect((await get("?type=link")).map((m) => m.seq)).toEqual([4]);
    expect((await get("?type=text")).map((m) => m.seq)).toEqual([2, 1]);
    expect((await get("?sort=oldest")).map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
    expect((await get("?sort=oldest&offset=3")).map((m) => m.seq)).toEqual([4, 5]);
    expect((await get("?sort=type")).map((m) => m.type)).toEqual(["command", "link", "text", "text", "voice"]);
    expect((await call("GET", "/messages/types", { cookie })).json()).toContainEqual({ type: "text", n: 2 });
    expect((await call("GET", "/messages?type=nope", { cookie })).statusCode).toBe(400);
  });
  it("shows who got which answer", async () => {
    await env.db.insert(summaries).values([{ groupId, memberId, level: "expert", startSeq: 1, endSeq: 2, text: "sum" }, { kind: "explain", term: "ROI", groupId, memberId, level: "beginner", text: "return" }]);
    const get = async (qs = "") => (await call("GET", `/answers${qs}`, { cookie })).json();
    expect(await get()).toHaveLength(2);
    expect(await get("?kind=explain")).toMatchObject([{ kind: "explain", term: "ROI", reader: "Ravi", text: "return" }]);
    expect(await get("?q=roi")).toHaveLength(1);
    expect(await get("?q=ravi")).toHaveLength(2);
  });
  it("sends a recap on demand, once", async () => {
    expect((await call("POST", `/groups/${groupId}/send-recap`, { cookie })).json().error).toContain("subscribed");
    await call("PATCH", `/groups/${groupId}`, { cookie, body: { settings: { recapDelivery: "group" } } });
    for (let i = 0; i < 2; i++) expect((await call("POST", `/groups/${groupId}/send-recap`, { cookie })).statusCode).toBe(200);
    expect((await env.queues.tasks.getJobs(["waiting"])).filter((j) => j.name === "recap")).toHaveLength(1);
    expect((await call("POST", `/groups/${groupId}/send-recap`, { cookie: await login("viewer@x.com") })).statusCode).toBe(403);
  });
  it("edits members and cleans names", async () => {
    await call("PATCH", `/members/${memberId}`, { cookie, body: { customName: "Ravi\n<b>", level: "expert" } });
    expect((await env.db.select().from(members))[0]).toMatchObject({ customName: "Ravi b", level: "expert" });
  });
  it("invites an admin, and won't remove yourself", async () => {
    mails.length = 0;
    expect((await call("POST", "/admins", { cookie, body: { email: "new@x.com", role: "viewer" } })).statusCode).toBe(200);
    expect(mails[0]!.to).toBe("new@x.com");
    expect((await call("POST", "/admins", { cookie, body: { email: "new@x.com", role: "viewer" } })).statusCode).toBe(409);
    expect(await login("new@x.com", "anything at all")).toBe("");
    const [me] = await env.db.select().from(adminUsers).where(eq(adminUsers.email, "owner@x.com"));
    expect((await call("DELETE", `/admins/${me!.id}`, { cookie })).statusCode).toBe(400);
  });
  it("serves a summary page without a login, until it's turned off", async () => {
    const token = await createPage(env.db, { key: "k", groupId, memberId, kind: "summary", markdown: "## Hi", messageCount: 2, startSeq: 1, endSeq: 2, days: 30 });
    const r = await call("GET", `/pages/${token}`);
    expect(r.statusCode).toBe(200);
    expect(Object.keys(r.json()).sort()).toEqual(["createdAt", "expiresAt", "group", "kind", "markdown", "messageCount", "note", "timezone"]);
    expect((await call("GET", "/pages/wrong")).statusCode).toBe(404);
    const { pages } = (await call("GET", "/summaries", { cookie })).json();
    expect(pages[0]).toMatchObject({ token, group: "Founders" });
    expect((await call("DELETE", `/pages/${pages[0].id}`)).statusCode).toBe(401);
    expect((await call("DELETE", `/pages/${pages[0].id}`, { cookie })).statusCode).toBe(200);
    expect((await call("GET", `/pages/${token}`)).statusCode).toBe(404);
  });
  it("shares a summary publicly, once, until it's turned off", async () => {
    const [s, e] = await env.db.insert(summaries).values([{ groupId, level: "expert", startSeq: 1, endSeq: 2, text: "_This covers the last 24 hours._\n\n## Shared" }, { kind: "explain", term: "ROI", groupId, level: "beginner", text: "x" }]).returning();
    const share = (id: number, cookie2 = cookie) => call("POST", `/answers/${id}/share`, { cookie: cookie2 });
    const first = (await share(s!.id)).json();
    expect(first.token).toMatch(/^[\w-]{20,}$/);
    expect((await share(s!.id)).json().token).toBe(first.token);
    const page = (await call("GET", `/pages/${first.token}`)).json();
    expect(page).toMatchObject({ markdown: "## Shared", note: "This covers the last 24 hours.", kind: "summary", messageCount: 2, group: "Founders" });
    const listed = (await call("GET", "/answers", { cookie })).json().find((a: { id: number }) => a.id === s!.id);
    expect(listed.share).toMatchObject({ id: first.id, token: first.token });
    expect((await share(e!.id)).statusCode).toBe(400);
    expect((await share(99999)).statusCode).toBe(404);
    expect((await share(s!.id, await login("viewer@x.com"))).statusCode).toBe(403);
    expect((await call("POST", `/answers/${s!.id}/share`)).statusCode).toBe(401);
    await call("DELETE", `/pages/${first.id}`, { cookie });
    expect((await call("GET", `/pages/${first.token}`)).statusCode).toBe(404);
    expect((await call("GET", "/answers", { cookie })).json().find((a: { id: number }) => a.id === s!.id).share).toBeNull();
    expect((await share(s!.id)).json().token).not.toBe(first.token);
    await env.db.delete(summaries).where(inArray(summaries.id, [s!.id, e!.id])); // the next test counts panel summaries
  });
  it("answers questions in the panel", async () => {
    const ask = async (body: object) => call("POST", "/ask", { cookie, body: { groupId, level: "expert", ...body } });
    await env.queues.tasks.drain(true);
    expect((await ask({ type: "summarise", range: { kind: "new" } })).statusCode).toBe(200);
    const r = await ask({ type: "explain", term: "ROI" });
    const jobs = (await env.queues.tasks.getJobs(["waiting"])).map((j) => j.data);
    expect(jobs).toContainEqual({ type: "summarise", groupId, memberId: null, level: "expert", length: "normal", to: 5, range: { kind: "hours", hours: 24 } });
    expect(jobs).toContainEqual({ type: "explain", groupId, memberId: null, level: "expert", length: "normal", term: "ROI" });
    expect((await call("GET", `/ask/${r.json().id}`, { cookie })).json()).toEqual({ done: false });
    // After a summary made here, "new" starts where that one ended.
    await env.queues.tasks.drain(true);
    await env.db.insert(summaries).values({ groupId, level: "expert", startSeq: 1, endSeq: 3, text: "s" });
    await ask({ type: "summarise", range: { kind: "new" } });
    expect((await env.queues.tasks.getJobs(["waiting"]))[0]!.data).toMatchObject({ range: { kind: "count", count: 2 } });
    expect((await ask({ type: "summarise", range: { kind: "hours", hours: 9999 } })).statusCode).toBe(400);
    expect((await ask({ type: "explain", term: "x", groupId: 99999 })).statusCode).toBe(404);
    expect((await call("GET", "/ask/tick", { cookie })).statusCode).toBe(400);
    expect((await call("POST", "/ask", { cookie: await login("viewer@x.com"), body: { groupId, level: "expert", type: "explain", term: "x" } })).statusCode).toBe(403);
  });
  it("switches to only me, dropping unsent messages", async () => {
    await env.queues.send("x@s.whatsapp.net", "later", { delay: 60_000 });
    expect((await call("PATCH", "/mode", { cookie, body: { private: true } })).statusCode).toBe(200);
    expect((await call("GET", "/mode", { cookie })).json()).toEqual({ private: true });
    expect(await env.queues.outbox.getJobCounts("delayed", "waiting")).toEqual({ delayed: 0, waiting: 0 });
    expect((await call("POST", `/groups/${groupId}/test-recap`, { cookie, body: { memberId } })).statusCode).toBe(400);
    await call("PATCH", "/mode", { cookie, body: { private: false } });
  });
  it("unlinks WhatsApp and deletes all data, for owners only", async () => {
    const viewer = await login("viewer@x.com");
    for (const u of ["/bot/unlink", "/data/delete"]) expect((await call("POST", u, { cookie: viewer, body: { confirm: "DELETE" } })).statusCode).toBe(403);
    await call("POST", "/bot/unlink", { cookie });
    expect(await getState(env.db, "unlink")).toMatchObject({ value: true });
    expect((await call("POST", "/data/delete", { cookie, body: { confirm: "delete" } })).statusCode).toBe(400);
    expect(await env.db.select().from(groups)).not.toHaveLength(0);
    expect((await call("POST", "/data/delete", { cookie, body: { confirm: "DELETE" } })).statusCode).toBe(200);
    expect(await env.db.select().from(groups)).toHaveLength(0);
    expect((await call("GET", "/audit", { cookie })).json()).toMatchObject([{ action: "data.delete" }]); // still logged in
  });
  it("hides internal errors", async () => {
    expect((await call("GET", "/groups/abc", { cookie })).statusCode).toBe(400);
    expect((await call("GET", "/groups/99999", { cookie })).statusCode).toBe(404);
    expect((await call("POST", "/jobs/nope/1/retry", { cookie })).statusCode).toBe(404);
  });
});
