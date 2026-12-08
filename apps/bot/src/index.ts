import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { HttpsProxyAgent } from "https-proxy-agent";
import qrcode from "qrcode-terminal";
import makeWASocket, { DisconnectReason, fetchLatestWaWebVersion, isLidUser, jidNormalizedUser, makeCacheableSignalKeyStore, WAMessageStubType, type GroupMetadata, type WAMessageContent, type WASocket } from "baileys";
import { cleanName, createLogger, createMailer, createQueues, loadConfig, QUEUES, redisConnection, type OutboxJob } from "@wa/core";
import { acquireBotLock, adminUsers, createDb, findMember, groupByJid, isPrivate, resolveMember, setMembership, setState, syncMembership, takeState, upsertGroup, waitForMigrations, type BotStatus, type Identity } from "@wa/db";
import { clearAuth, postgresAuth } from "./auth-store.ts";
import { handleMessage, handleUpdate, usernameOf, type IngestDeps } from "./ingest.ts";

const cfg = loadConfig();
const log = createLogger("bot", cfg.LOG_LEVEL);
const db = createDb(cfg.DATABASE_URL);
const queues = createQueues(cfg.REDIS_URL);
const redis = new Redis(redisConnection(cfg.REDIS_URL));
const mail = createMailer(cfg);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const between = (a: number, b: number) => a + Math.random() * (b - a);

let sock: WASocket | null = null;
let stopping = false;
let timer: NodeJS.Timeout | undefined;
let failures = 0;
let qrRounds = 0;
let status: BotStatus = { connection: "connecting", since: new Date().toISOString() };
let downSince: number | null = Date.now();
let alerted = false;
// Messages we sent lately: WhatsApp asks for them again when a phone couldn't decrypt one.
const sent = new Map<string, WAMessageContent>();

async function setStatus(next: Omit<BotStatus, "since">) {
  status = { ...next, since: next.connection === status.connection ? status.since : new Date().toISOString() };
  if (next.connection === "open") { downSince = null; alerted = false; } else downSince ??= Date.now();
  await setState(db, "status", status);
}

async function alertAdmins(subject: string, text: string) {
  if (!mail) return;
  for (const a of await db.select({ email: adminUsers.email, role: adminUsers.role }).from(adminUsers)) {
    if (a.role === "owner") await mail(a.email, subject, text).catch((err) => log.error({ err }, "alert email failed"));
  }
}

const me = () => ({ pn: sock?.user?.id ? jidNormalizedUser(sock.user.id) : undefined, lid: sock?.user?.lid ? jidNormalizedUser(sock.user.lid) : undefined });

const deps: IngestDeps = {
  db, queues, log, me,
  cooldown: async (key, seconds) => (await redis.set(`cooldown:${key}`, "1", "EX", seconds, "NX")) === "OK",
  groupName: async (jid) => (await sock!.groupMetadata(jid).catch(() => null))?.subject ?? "Unknown group",
  otherId: async (jid) => {
    const map = sock?.signalRepository.lidMapping;
    return map ? (isLidUser(jid) ? map.getPNForLID(jid) : map.getLIDForPN(jid)) : null;
  },
};

// One thing at a time, in arrival order, so sequence numbers match the chat.
let chain: Promise<unknown> = Promise.resolve();
const inOrder = (what: string, fn: () => Promise<unknown>) => { chain = chain.then(fn).catch((err) => log.error({ err, what }, "handler failed")); };

const idsOf = (p: { id: string; lid?: string | undefined; phoneNumber?: string | undefined }): Identity => {
  const who: Identity = {};
  for (const raw of [p.id, p.lid, p.phoneNumber]) {
    if (!raw) continue;
    const jid = jidNormalizedUser(raw.includes("@") ? raw : `${raw}@s.whatsapp.net`);
    if (isLidUser(jid)) who.lid = jid; else who.pn = jid;
  }
  return who;
};
const isMe = (who: Identity) => (who.lid && who.lid === me().lid) || (who.pn && who.pn === me().pn);

async function syncGroup(meta: GroupMetadata) {
  if (meta.isCommunity || meta.isCommunityAnnounce) return;
  const group = await upsertGroup(db, meta.id, meta.subject || "Unnamed group");
  if (group.status !== "active") return;
  const ids: number[] = [];
  for (const p of meta.participants) {
    const who = idsOf(p);
    if (!isMe(who)) ids.push((await resolveMember(db, { ...who, pushName: p.notify ? cleanName(p.notify) : null, username: usernameOf(p.username) })).id);
  }
  if (ids.length) await syncMembership(db, group.id, ids);
}
const syncAllGroups = async () => { for (const meta of Object.values(await sock!.groupFetchAllParticipating())) await syncGroup(meta); };

async function connect() {
  if (stopping) return;
  const { state, saveCreds } = await postgresAuth(db);
  // An outdated WhatsApp Web version is refused with 405, so use the live one when we can read it.
  const live = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(10_000) }).catch(() => null);
  const proxy = cfg.WA_PROXY_URL ? new HttpsProxyAgent(cfg.WA_PROXY_URL) : undefined;
  const s = makeWASocket({
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys) },
    logger: log.child({ module: "baileys" }, { level: "warn" }) as never,
    ...(live?.isLatest ? { version: live.version } : {}),
    ...(proxy ? { agent: proxy, fetchAgent: proxy } : {}),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    getMessage: async (key) => sent.get(key.id ?? ""),
  });
  sock = s;

  // An unlinked account must not save itself again.
  s.ev.on("creds.update", () => inOrder("creds", async () => { if (s === sock) await saveCreds(); }));
  s.ev.on("messages.upsert", ({ messages }) => { for (const m of messages) inOrder("message", () => handleMessage(deps, m)); });
  s.ev.on("messages.update", (updates) => { for (const u of updates) inOrder("update", () => handleUpdate(deps, u, WAMessageStubType.REVOKE)); });
  s.ev.on("groups.upsert", (metas) => { for (const m of metas) inOrder("group", () => syncGroup(m)); });
  s.ev.on("groups.update", (updates) => { for (const u of updates) if (u.id && u.subject) inOrder("group name", () => upsertGroup(db, u.id!, u.subject!)); });
  s.ev.on("group-participants.update", (u) => inOrder("participants", async () => {
    const group = await groupByJid(db, u.id);
    if (group?.status !== "active") return;
    for (const p of u.participants) {
      const who = idsOf(p);
      if (isMe(who)) continue;
      if (u.action === "add") await setMembership(db, group.id, (await resolveMember(db, { ...who, username: usernameOf(p.username) })).id, true);
      if (u.action === "remove") { const m = await findMember(db, who); if (m) await setMembership(db, group.id, m.id, false); }
    }
  }));
  s.ev.on("connection.update", (u) => {
    if (s !== sock) return; // an old socket
    if (u.qr) {
      log.info("Scan this QR code with the phone to link: WhatsApp > Linked devices > Link a device");
      qrcode.generate(u.qr, { small: true });
      void setStatus({ connection: "qr", qr: u.qr });
    }
    if (u.connection === "open") {
      failures = 0; qrRounds = 0;
      log.info({ version: live?.version?.join(".") }, "Connected to WhatsApp");
      void setStatus({ connection: "open", phone: me().pn?.split("@")[0] ?? "" });
      if (outbox.isRunning()) outbox.resume(); else void outbox.run();
      inOrder("group sync", syncAllGroups);
    }
    if (u.connection === "close") void onClose(u.lastDisconnect?.error);
  });
}

async function onClose(error: Error | undefined) {
  sock = null;
  if (outbox.isRunning()) void outbox.pause(true);
  if (stopping) return;
  const code = (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
  const lastError = `${code ?? "?"}: ${error?.message ?? "closed"}`;
  const again = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => void connect().catch((err) => onClose(err as Error)), ms); };
  log.warn({ code, message: error?.message }, "WhatsApp connection closed");
  if (code === DisconnectReason.restartRequired) return again(0); // normal, right after pairing
  if (code === DisconnectReason.loggedOut) {
    await clearAuth(db);
    await setStatus({ connection: "closed", lastError: "The phone unlinked the bot. Scan a new QR code." });
    await alertAdmins("WhatsApp bot was unlinked", `Open ${cfg.APP_URL} and scan the new QR code with the bot's phone.`);
    return again(5000);
  }
  if (code === DisconnectReason.forbidden) {
    // Hammering a banned number only makes it worse.
    await setStatus({ connection: "banned", lastError });
    return alertAdmins("WhatsApp refused the bot's number", "WhatsApp answered 403, which usually means the number is restricted or banned. Check the phone.");
  }
  if (status.connection === "qr" && ++qrRounds >= 5) {
    return setStatus({ connection: "closed", lastError: "Nobody scanned the QR code. Press Reconnect in the panel for a new one." });
  }
  failures++;
  if (status.connection !== "qr" || failures > 1) await setStatus({ connection: "closed", lastError });
  if (code === DisconnectReason.connectionReplaced) return again(60_000);
  again(Math.min(2 ** Math.min(failures, 6) * 1000, 60_000) + between(0, 1000));
}

/** Unlinks the WhatsApp account, then shows a QR code for the next one. */
async function unlink() {
  log.info("Unlinking the WhatsApp account");
  clearTimeout(timer);
  const s = sock;
  sock = null; // its events are ignored from here on
  if (outbox.isRunning()) void outbox.pause(true);
  await setStatus({ connection: "connecting" });
  if (s) await Promise.race([s.logout(), sleep(10_000)]).catch(() => {});
  s?.end(undefined);
  await sleep(2000); // let its last writes land before they're cleared
  inOrder("unlink", () => clearAuth(db));
  await chain;
  failures = 0; qrRounds = 0;
  await connect().catch((err) => onClose(err as Error));
}

// Sends queued messages one by one, at a human pace. Runs only while connected.
const outbox = new Worker<OutboxJob>(QUEUES.outbox, async ({ data }) => {
  const s = sock;
  if (!s || status.connection !== "open") throw new Error("Not connected");
  if (await isPrivate(db)) return; // "only me" mode: nothing leaves this account
  await s.sendPresenceUpdate("composing", data.jid).catch(() => {});
  await sleep(between(1000, 2500));
  if (s !== sock || (await isPrivate(db))) return;
  const msg = await s.sendMessage(data.jid, { text: data.text, ...(data.mentions ? { mentions: data.mentions } : {}) });
  if (msg?.key.id && msg.message) {
    sent.set(msg.key.id, msg.message);
    if (sent.size > 300) sent.delete(sent.keys().next().value!);
  }
  await s.sendPresenceUpdate("paused", data.jid).catch(() => {});
  await sleep(between(1500, 3500));
}, { connection: redisConnection(cfg.REDIS_URL), concurrency: 1, autorun: false });
outbox.on("error", (err) => log.error({ err }, "outbox error"));
outbox.on("failed", (job, err) => log.warn({ job: job?.id, err: err.message }, "sending failed"));

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  log.info("Stopping");
  setTimeout(() => process.exit(code), 8000).unref();
  clearTimeout(timer);
  await outbox.close().catch(() => {});
  sock?.end(undefined); // closes the connection without unlinking the phone
  await chain;
  await setState(db, "status", { ...status, connection: "closed", lastError: "The bot is restarting" }).catch(() => {});
  await releaseLock?.().catch(() => {});
  process.exit(code);
}
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());

await waitForMigrations(db, (m) => log.info(m));
const releaseLock: (() => Promise<void>) | undefined = await acquireBotLock(cfg.DATABASE_URL, () => log.info("Another bot is running; waiting for it to stop"), () => { log.error("Lost the bot lock; restarting"); void stop(1); });

// Requests from the panel, and alerts.
let unlinking = false;
setInterval(() => void (async () => {
  if (unlinking) return;
  if (await takeState(db, "unlink")) {
    unlinking = true;
    return unlink().finally(() => { unlinking = false; });
  }
  const request = await takeState<"reconnect" | "sync">(db, "request");
  if (request === "reconnect" && status.connection !== "open") { failures = 0; qrRounds = 0; clearTimeout(timer); sock?.end(undefined); sock = null; await connect(); }
  if (request === "sync" && status.connection === "open") inOrder("group sync", syncAllGroups);
})().catch((err) => log.error({ err }, "panel request failed")), 5000);
setInterval(() => void (async () => {
  await setState(db, "status", status); // heartbeat
  if (downSince && !alerted && Date.now() - downSince > 10 * 60_000) {
    alerted = true;
    await alertAdmins("WhatsApp bot is disconnected", `It has been offline for 10 minutes (${status.lastError ?? status.connection}). Open ${cfg.APP_URL}.`);
  }
})().catch((err) => log.error({ err }, "heartbeat failed")), 60_000);

await connect().catch((err) => onClose(err as Error));
