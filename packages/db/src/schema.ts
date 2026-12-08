import { sql } from "drizzle-orm";
import { boolean, date, doublePrecision, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

const id = () => integer().primaryKey().generatedAlwaysAsIdentity();
const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => at("created_at").notNull().defaultNow();

export type GroupStatus = "pending" | "active" | "paused";
export type Level = "beginner" | "intermediate" | "expert";
export type SummaryLength = "short" | "normal" | "detailed";
export type EnrichmentStatus = "none" | "pending" | "done" | "failed" | "skipped";
export type AnswerKind = "summary" | "explain" | "recap";
export type MessageType = "text" | "voice" | "image" | "video" | "document" | "poll" | "location" | "contact" | "other";

/** What the worker needs to download a file, or the links to read. Removed once processed. */
export type MediaInfo = {
  mediaKey?: string; // base64
  directPath?: string;
  url?: string;
  mimetype?: string;
  seconds?: number;
  bytes?: number;
  fileName?: string;
  links?: string[];
  preview?: { title?: string; description?: string };
};

export const groups = pgTable("groups", {
  id: id(),
  jid: text().notNull().unique(),
  name: text().notNull(),
  status: text().$type<GroupStatus>().notNull().default("pending"),
  settings: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  lastSeq: integer("last_seq").notNull().default(0),
  createdAt: createdAt(),
});

/** One row per person. WhatsApp may know them by a LID, a phone number (pn), or both. */
export const members = pgTable("members", {
  id: id(),
  lid: text().unique(),
  pn: text().unique(),
  pushName: text("push_name"),
  verifiedName: text("verified_name"),
  username: text(), // WhatsApp @username, without the @
  customName: text("custom_name"),
  level: text().$type<Level>(), // null: the group's default
  summaryLength: text("summary_length").$type<SummaryLength>().notNull().default("normal"),
  firstSeen: at("first_seen").notNull().defaultNow(),
  lastSeen: at("last_seen").notNull().defaultNow(),
});

export const groupMembers = pgTable("group_members", {
  groupId: integer("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  memberId: integer("member_id").notNull().references(() => members.id, { onDelete: "cascade" }),
  active: boolean().notNull().default(true),
  subscribed: boolean().notNull().default(false),
  lastSpoke: at("last_spoke"),
}, (t) => [primaryKey({ columns: [t.groupId, t.memberId] })]);

export const memberNameHistory = pgTable("member_name_history", {
  id: id(),
  memberId: integer("member_id").notNull().references(() => members.id, { onDelete: "cascade" }),
  name: text().notNull(),
  source: text().notNull(),
  seenAt: at("seen_at").notNull().defaultNow(),
});

export const memberTermsSeen = pgTable("member_terms_seen", {
  memberId: integer("member_id").notNull().references(() => members.id, { onDelete: "cascade" }),
  term: text().notNull(),
  firstExplainedAt: at("first_explained_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.memberId, t.term] })]);

export const messages = pgTable("messages", {
  id: id(),
  groupId: integer("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  waId: text("wa_id").notNull(),
  seq: integer().notNull(),
  memberId: integer("member_id").references(() => members.id, { onDelete: "set null" }),
  type: text().$type<MessageType>().notNull(),
  text: text().notNull().default(""),
  enrichedText: text("enriched_text"),
  enrichmentStatus: text("enrichment_status").$type<EnrichmentStatus>().notNull().default("none"),
  media: jsonb().$type<MediaInfo>(),
  replyToWaId: text("reply_to_wa_id"),
  forwarded: boolean().notNull().default(false),
  isCommand: boolean("is_command").notNull().default(false),
  edited: boolean().notNull().default(false),
  deleted: boolean().notNull().default(false),
  sentAt: at("sent_at").notNull(),
}, (t) => [
  uniqueIndex("messages_group_wa").on(t.groupId, t.waId),
  uniqueIndex("messages_group_seq").on(t.groupId, t.seq),
  index("messages_group_sent").on(t.groupId, t.sentAt),
  index("messages_pending").on(t.groupId).where(sql`enrichment_status = 'pending'`),
]);

export const blocks = pgTable("blocks", {
  id: id(),
  groupId: integer("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  startSeq: integer("start_seq").notNull(),
  endSeq: integer("end_seq").notNull(),
  summary: text().notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("blocks_range").on(t.groupId, t.startSeq, t.endSeq)]);

/** Everything the bot wrote for people, so admins can read it. A recap has no member. */
export const summaries = pgTable("summaries", {
  id: id(),
  kind: text().$type<AnswerKind>().notNull().default("summary"),
  term: text(), // what was explained
  groupId: integer("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  memberId: integer("member_id").references(() => members.id, { onDelete: "cascade" }),
  level: text().$type<Level>().notNull(),
  startSeq: integer("start_seq"), // null for an explanation
  endSeq: integer("end_seq"),
  text: text().notNull(),
  createdAt: createdAt(),
}, (t) => [index("summaries_group").on(t.groupId, t.createdAt)]);

export const recaps = pgTable("recaps", {
  id: id(),
  groupId: integer("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  day: date({ mode: "string" }).notNull(),
  level: text().$type<Level>().notNull(),
  text: text().notNull(),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("recaps_unique").on(t.groupId, t.day, t.level)]);

/** A summary or recap as a web page. Whoever has the token can read it, without logging in. */
export const pages = pgTable("pages", {
  id: id(),
  token: text().notNull().unique(),
  key: text().notNull().unique(), // what it was made for, so a retried job reuses it
  groupId: integer("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  memberId: integer("member_id").references(() => members.id, { onDelete: "cascade" }), // who asked; null for a recap
  kind: text().$type<"summary" | "recap">().notNull(),
  markdown: text().notNull(),
  note: text().notNull().default(""),
  messageCount: integer("message_count").notNull(),
  startSeq: integer("start_seq").notNull(),
  endSeq: integer("end_seq").notNull(),
  expiresAt: at("expires_at").notNull(),
  createdAt: createdAt(),
}, (t) => [index("pages_group").on(t.groupId, t.startSeq, t.endSeq)]);

export const linkCache = pgTable("link_cache", {
  url: text().primaryKey(),
  status: text().$type<"ok" | "partial" | "failed">().notNull(),
  content: text().notNull(),
  fetchedAt: at("fetched_at").notNull().defaultNow(),
});

export const usage = pgTable("usage", {
  id: id(),
  groupId: integer("group_id").references(() => groups.id, { onDelete: "set null" }),
  kind: text().notNull(),
  inputTokens: integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  audioSeconds: integer("audio_seconds").notNull().default(0),
  costUsd: doublePrecision("cost_usd").notNull(),
  createdAt: createdAt(),
}, (t) => [index("usage_group").on(t.groupId, t.createdAt)]);

export type Role = "owner" | "viewer";
export const adminUsers = pgTable("admin_users", {
  id: id(),
  email: text().notNull().unique(),
  passwordHash: text("password_hash"), // null until an invite is accepted
  role: text().$type<Role>().notNull().default("owner"),
  createdAt: createdAt(),
});

export const adminSessions = pgTable("admin_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: integer("user_id").notNull().references(() => adminUsers.id, { onDelete: "cascade" }),
  expiresAt: at("expires_at").notNull(),
});

export const passwordResets = pgTable("password_resets", {
  tokenHash: text("token_hash").primaryKey(),
  userId: integer("user_id").notNull().references(() => adminUsers.id, { onDelete: "cascade" }),
  expiresAt: at("expires_at").notNull(),
  usedAt: at("used_at"),
});

export const auditLog = pgTable("audit_log", {
  id: id(),
  userEmail: text("user_email").notNull(),
  action: text().notNull(),
  detail: jsonb().$type<unknown>(),
  createdAt: createdAt(),
});

/** Small key/value state shared by the processes: bot status, QR code, reconnect requests. */
export const botState = pgTable("bot_state", {
  key: text().primaryKey(),
  value: jsonb().$type<unknown>().notNull(),
  updatedAt: at("updated_at").notNull().defaultNow(),
});

/** The WhatsApp session. These rows are a credential: whoever has them controls the bot number. */
export const waAuth = pgTable("wa_auth", {
  type: text().notNull(),
  id: text().notNull(),
  value: text().notNull(),
}, (t) => [primaryKey({ columns: [t.type, t.id] })]);
