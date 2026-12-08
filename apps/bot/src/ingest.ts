import { eq } from "drizzle-orm";
import { isJidGroup, isLidUser, isPnUser, jidNormalizedUser, type WAMessage, type WAMessageKey } from "baileys";
import { ABOUT_TEXT, cleanName, cleanText, HELP_TEXT, nameOf, parseCommand, readSettings, type Command, type Logger, type Queues } from "@wa/core";
import { activeGroupsOf, editMessage, findMember, groupByJid, isPrivate, markDeleted, members, resolveMember, saveMessage, setSubscribed, upsertGroup, type Db, type Group, type Identity, type Member } from "@wa/db";
import { extract, type Extracted } from "./extract.ts";

export type IngestDeps = {
  db: Db;
  queues: Queues;
  log: Logger;
  /** Returns true the first time in `seconds`, false until then. */
  cooldown: (key: string, seconds: number) => Promise<boolean>;
  /** The bot's own ids. */
  me: () => { pn?: string | undefined; lid?: string | undefined };
  groupName: (jid: string) => Promise<string>;
  /** Asks WhatsApp's LID/phone mapping for the other half of an identity. */
  otherId: (jid: string) => Promise<string | null>;
};

const MAX_COMMAND_AGE_MS = 10 * 60_000;
const jidOf = (m: Member) => m.pn ?? m.lid!;

async function identityOf(d: IngestDeps, a?: string | null, b?: string | null): Promise<Identity> {
  const who: Identity = {};
  for (const raw of [a, b]) {
    if (!raw) continue;
    const jid = jidNormalizedUser(raw);
    if (isLidUser(jid)) who.lid = jid;
    else if (isPnUser(jid)) who.pn = jid;
  }
  if (who.lid && !who.pn) who.pn = await d.otherId(who.lid).then((j) => (j ? jidNormalizedUser(j) : null)).catch(() => null);
  else if (who.pn && !who.lid) who.lid = await d.otherId(who.pn).then((j) => (j ? jidNormalizedUser(j) : null)).catch(() => null);
  return who;
}

/** A WhatsApp username, if it looks like one. */
export const usernameOf = (raw?: string | null) => raw?.match(/^@?([\w.]{1,40})$/)?.[1] ?? null;

/** Mentions arrive as "@<digits>"; store the person's name instead. */
async function nameMentions(d: IngestDeps, text: string, mentions: string[], solo: boolean): Promise<string> {
  let out = text;
  const me = d.me();
  for (const raw of mentions) {
    const jid = jidNormalizedUser(raw);
    const digits = jid.split("@")[0]!;
    const isMe = jid === me.pn || jid === me.lid;
    // In "only me" mode the account is a person, not a bot.
    const m = isMe ? (solo ? await findMember(d.db, me as Identity) : null) : await findMember(d.db, isLidUser(jid) ? { lid: jid } : { pn: jid });
    if (m || isMe) out = out.replaceAll(`@${digits}`, `@${m ? nameOf(m).name : solo ? "you" : "bot"}`);
  }
  return out;
}

export async function handleMessage(d: IngestDeps, msg: WAMessage): Promise<void> {
  const chat = msg.key.remoteJid;
  if (!chat || !msg.key.id) return;
  if (!isJidGroup(chat) && (msg.key.fromMe || (!isLidUser(chat) && !isPnUser(chat)))) return;
  const solo = await isPrivate(d.db);
  // Normally our own messages are the bot's. In "only me" mode they're the owner's, and private chats are left alone.
  if (solo ? !isJidGroup(chat) : msg.key.fromMe) return;
  const content = extract(msg.message);
  if (!content) return;
  const sentAt = new Date(Number(msg.messageTimestamp ?? Date.now() / 1000) * 1000);
  const fresh = Date.now() - sentAt.getTime() < MAX_COMMAND_AGE_MS;
  if (isJidGroup(chat)) await inGroup(d, msg, chat, content, sentAt, fresh, solo);
  else if (fresh) await inDm(d, msg, chat, content);
}

async function inGroup(d: IngestDeps, msg: WAMessage, chat: string, content: Extracted, sentAt: Date, fresh: boolean, solo: boolean) {
  // A group we haven't seen is recorded as pending; nothing in it is stored until an admin approves it.
  const group = (await groupByJid(d.db, chat)) ?? (await upsertGroup(d.db, chat, await d.groupName(chat)));
  if (group.status !== "active") return;
  const me = d.me();
  const who = msg.key.fromMe ? me as Identity : await identityOf(d, msg.key.participant, msg.key.participantAlt);
  if (!who.lid && !who.pn) return;
  const member = await resolveMember(d.db, { ...who, pushName: msg.pushName ? cleanName(msg.pushName) : null, verifiedName: msg.verifiedBizName ? cleanName(msg.verifiedBizName) : null, username: msg.key.fromMe ? null : usernameOf(msg.key.participantUsername) });

  const mentioned = content.mentions.map((j) => jidNormalizedUser(j)).some((j) => j === me.pn || j === me.lid);
  const command = content.type === "text" && !solo ? parseCommand(content.text, { mentioned, isReply: Boolean(content.replyTo), dm: false }) : null;
  const enrich = !command && shouldEnrich(content, group);
  const saved = await saveMessage(d.db, {
    groupId: group.id, waId: msg.key.id!, memberId: member.id, type: content.type,
    text: cleanText(await nameMentions(d, content.text, content.mentions, solo)).slice(0, 20_000),
    media: command ? null : content.media, enrichmentStatus: enrich ? "pending" : content.media && !command ? "skipped" : "none",
    replyToWaId: content.replyTo, forwarded: content.forwarded, isCommand: Boolean(command), sentAt,
  });
  if (!saved) return; // already stored
  if (enrich) await d.queues.enrich.add("enrich", { messageId: saved.id });
  if (command && fresh) await runCommand(d, command, { member, group, to: saved.seq - 1, waId: msg.key.id!, quoted: content.replyTo, inGroup: true });
}

function shouldEnrich(c: Extracted, group: Group): boolean {
  if (!c.media) return false;
  const s = readSettings(group.settings);
  if (c.media.links) return s.link;
  if ((c.media.bytes ?? 0) > s.maxFileMb * 1024 * 1024) return false;
  switch (c.type) {
    case "voice": return s.voice && (c.media.seconds ?? 0) <= s.maxVoiceSeconds;
    case "video": return s.video && (c.media.seconds ?? 0) <= s.maxVideoSeconds;
    case "image": return s.image;
    case "document": return s.document;
    default: return false;
  }
}

async function inDm(d: IngestDeps, msg: WAMessage, chat: string, content: Extracted) {
  const who = await identityOf(d, chat, msg.key.remoteJidAlt);
  const known = await findMember(d.db, who);
  // Strangers, and people who left, get no answer at all.
  const inGroups = known ? await activeGroupsOf(d.db, known.id) : [];
  if (!known || !inGroups.length || content.type !== "text") return;
  const command = parseCommand(content.text, { mentioned: false, isReply: false, dm: true });
  if (!command) return;
  const member = await resolveMember(d.db, { ...who, pushName: msg.pushName ? cleanName(msg.pushName) : null });
  if (command.name === "help" && !(await d.cooldown(`help:${member.id}`, 60))) return; // don't answer every "ok"
  const group = inGroups[0]!.group;
  await runCommand(d, command, { member, group, to: group.lastSeq, waId: msg.key.id!, quoted: null, inGroup: false });
}

async function runCommand(d: IngestDeps, c: Command, ctx: { member: Member; group: Group; to: number; waId: string; quoted: string | null; inGroup: boolean }) {
  const { member, group } = ctx;
  const id = ctx.waId.replace(/[^\w]/g, "");
  const reply = (text: string) => d.queues.send(jidOf(member), text, { key: `reply-${group.id}-${id}` });
  const update = (set: Partial<typeof members.$inferInsert>) => d.db.update(members).set(set).where(eq(members.id, member.id));
  d.log.info({ command: c.name, group: group.id, member: member.id }, "command");
  switch (c.name) {
    case "summarise": case "explain": {
      const wait = readSettings(group.settings).cooldownSeconds;
      if (wait && !(await d.cooldown(`ask:${member.id}`, wait))) {
        if (await d.cooldown(`askmsg:${member.id}`, wait)) await reply("One at a time, please. Try again in a couple of minutes.");
        return;
      }
      const job = c.name === "explain"
        ? { type: "explain" as const, groupId: group.id, memberId: member.id, term: cleanText(c.term) }
        : { type: "summarise" as const, groupId: group.id, memberId: member.id, to: ctx.to, inGroup: ctx.inGroup, range: c.range.kind === "reply" ? { kind: "reply" as const, ...(ctx.quoted ? { waId: ctx.quoted } : {}) } : c.range };
      await d.queues.tasks.add(job.type, job, { jobId: `cmd-${group.id}-${id}` });
      return;
    }
    case "level":
      if (!c.level) return reply("Pick one: /level beginner, /level intermediate or /level expert");
      await update({ level: c.level });
      return reply(`Done. Your summaries are now at *${c.level}* level.`);
    case "length":
      await update({ summaryLength: c.length });
      return reply(`Done. Your summaries are now *${c.length}*.`);
    case "name": {
      const name = cleanName(c.value);
      if (name.length < 2) return reply("Write your name after the command, like: /name Ravi K");
      await update({ customName: name });
      return reply(`Done. I'll call you *${name}*.`);
    }
    case "subscribe": case "stop": {
      const on = c.name === "subscribe";
      const all = await activeGroupsOf(d.db, member.id);
      await setSubscribed(d.db, member.id, all.map((g) => g.group.id), on);
      return reply(on ? "You're subscribed to the daily recap. Send /stop any time to leave." : "Done. No more daily recaps.");
    }
    case "about": return reply(ABOUT_TEXT);
    case "help": return reply(HELP_TEXT);
  }
}

/** Edits and deletions. */
export async function handleUpdate(d: IngestDeps, u: { key: WAMessageKey; update: Partial<WAMessage> }, revokeStub: number): Promise<void> {
  const chat = u.key.remoteJid;
  if (!chat || !u.key.id || !isJidGroup(chat)) return;
  const group = await groupByJid(d.db, chat);
  if (!group) return;
  if (u.update.messageStubType === revokeStub) return markDeleted(d.db, group.id, u.key.id);
  const edited = u.update.message?.editedMessage?.message;
  if (!edited) return;
  const content = extract(edited);
  const editor = await findMember(d.db, u.key.fromMe ? d.me() as Identity : await identityOf(d, u.key.participant, u.key.participantAlt));
  if (content && editor) await editMessage(d.db, group.id, u.key.id, editor.id, cleanText(await nameMentions(d, content.text, content.mentions, await isPrivate(d.db))).slice(0, 20_000));
}
