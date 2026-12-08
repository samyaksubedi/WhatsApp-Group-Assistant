import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { downloadContentFromMessage, type MediaType } from "baileys";
import { eq, inArray } from "drizzle-orm";
import { cleanText, documentPrompt, imagePrompt, linkPrompt, readLink, readSettings, type LinkContent } from "@wa/core";
import { dropBlocksAt, linkCache, messages, type Group, type MediaInfo, type Message } from "@wa/db";
import { loadGroup, type Deps } from "./deps.ts";
import { overBudget } from "./summarise.ts";

const run = promisify(execFile);
const MEDIA: Record<string, MediaType> = { voice: "audio", image: "image", video: "video", document: "document" };

export type Download = (media: MediaInfo, type: MediaType, maxBytes: number) => Promise<Buffer>;
export const download: Download = async (media, type, maxBytes) => {
  if (!media.mediaKey) throw new Error("No media key");
  const stream = await downloadContentFromMessage({ mediaKey: Buffer.from(media.mediaKey, "base64"), directPath: media.directPath ?? null, url: media.url ?? null }, type, { options: { signal: AbortSignal.timeout(90_000) } });
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of stream as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > maxBytes) { stream.destroy(); throw new Error("File too large"); }
    chunks.push(c);
  }
  return Buffer.concat(chunks);
};

/** Turns a message's media or links into text. Safe to run twice. */
export async function enrich(d: Deps, messageId: number, get: Download = download, read: typeof readLink = readLink): Promise<void> {
  const [msg] = await d.db.select().from(messages).where(eq(messages.id, messageId));
  if (!msg?.media || msg.deleted || msg.enrichmentStatus === "done") return;
  const group = await loadGroup(d.db, msg.groupId);
  if (await overBudget(d, group)) {
    await d.db.update(messages).set({ enrichmentStatus: "skipped" }).where(eq(messages.id, msg.id));
    return;
  }
  const text = msg.media.links ? await links(d, msg, msg.media, read) : await media(d, group, msg, msg.media, get);
  await d.db.update(messages).set({ enrichedText: text.slice(0, 8000), enrichmentStatus: "done", media: null }).where(eq(messages.id, msg.id));
  await dropBlocksAt(d.db, msg.groupId, msg.seq); // notes written before this text existed
}

export async function enrichFailed(d: Deps, messageId: number) {
  await d.db.update(messages).set({ enrichmentStatus: "failed" }).where(eq(messages.id, messageId));
}

async function media(d: Deps, group: Group, msg: Message, info: MediaInfo, get: Download): Promise<string> {
  const s = readSettings(group.settings);
  const meta = { groupId: group.id };
  const data = await get(info, MEDIA[msg.type]!, s.maxFileMb * 1024 * 1024);
  const seconds = info.seconds ?? 0;
  switch (msg.type) {
    case "voice": {
      const mime = info.mimetype ?? "";
      const ext = mime.includes("mp4") ? "m4a" : mime.includes("mpeg") ? "mp3" : mime.includes("wav") ? "wav" : "ogg";
      const said = await d.llm.transcribe({ ...meta, kind: "voice", data, fileName: `voice.${ext}`, seconds });
      return `[Voice note, ${seconds}s] ${cleanText(said) || "(nothing said)"}`;
    }
    case "image":
      return `[Image: ${cleanText(await d.llm.image({ ...meta, kind: "image", system: imagePrompt, data, mimetype: info.mimetype?.split(";")[0] ?? "image/jpeg" }))}]`;
    case "video": return video(d, group.id, data, seconds);
    case "document": {
      const text = (await documentText(data, info)).replace(/\s+/g, " ").trim().slice(0, 30_000);
      if (!text) return "[Document, content not readable]";
      const short = text.length > 600 ? await d.llm.text({ ...meta, kind: "document", system: documentPrompt, user: `<document>\n${text}\n</document>` }) : text;
      return `[Document: ${cleanText(short)}]`;
    }
    default: throw new Error(`Can't process ${msg.type}`);
  }
}

async function documentText(data: Buffer, info: MediaInfo): Promise<string> {
  const kind = `${info.mimetype ?? ""} ${info.fileName ?? ""}`.toLowerCase();
  if (kind.includes("pdf")) {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(data)), { mergePages: true });
    return text;
  }
  if (kind.includes("wordprocessingml") || kind.includes(".docx")) {
    const mammoth = await import("mammoth");
    return (await mammoth.default.extractRawText({ buffer: data })).value;
  }
  if (/text\/|\.(txt|md|csv|json)\b/.test(kind)) return cleanText(data.toString("utf8"));
  return "";
}

async function video(d: Deps, groupId: number, data: Buffer, seconds: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "wa-video-"));
  // Only local files: a crafted video must not make ffmpeg open URLs.
  const ffmpeg = (...args: string[]) => run("ffmpeg", ["-nostdin", "-v", "error", "-protocol_whitelist", "file", "-f", "mov", "-i", join(dir, "in.mp4"), ...args], { timeout: 90_000 });
  try {
    await writeFile(join(dir, "in.mp4"), data);
    await ffmpeg("-frames:v", "1", "-vf", "scale='min(1024,iw)':-2", join(dir, "frame.jpg"));
    const picture = await d.llm.image({ groupId, kind: "video", system: imagePrompt, data: await readFile(join(dir, "frame.jpg")), mimetype: "image/jpeg" });
    let said = "";
    try {
      await ffmpeg("-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", join(dir, "audio.mp3"));
      said = await d.llm.transcribe({ groupId, kind: "video", data: await readFile(join(dir, "audio.mp3")), fileName: "audio.mp3", seconds });
    } catch (err) {
      // Fine for a silent video; a failed transcription is retried.
      if (!/does not contain any stream|matches no streams/i.test(String((err as { stderr?: string }).stderr ?? ""))) throw err;
    }
    return `[Video, ${seconds}s. Opening picture: ${cleanText(picture)}${said ? ` Said: ${cleanText(said)}` : ""}]`;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function links(d: Deps, msg: Message, info: MediaInfo, read: typeof readLink): Promise<string> {
  const urls = info.links ?? [];
  const cached = new Map((await d.db.select().from(linkCache).where(inArray(linkCache.url, urls))).map((c) => [c.url, c]));
  const out: string[] = [];
  for (const url of urls) {
    const hit = cached.get(url);
    if (hit && hit.status !== "failed") { out.push(hit.content); continue; }
    const page = await read(url, info.preview);
    const content = await describe(d, msg.groupId, page);
    await d.db.insert(linkCache).values({ url, status: page.status, content }).onConflictDoUpdate({ target: linkCache.url, set: { status: page.status, content, fetchedAt: new Date() } });
    out.push(content);
  }
  return out.join(" ");
}

async function describe(d: Deps, groupId: number, page: LinkContent): Promise<string> {
  if (page.status === "failed") return "[Link, content not accessible]";
  if (page.status === "partial") return `[Link, only the preview was available: ${[page.title, page.text].filter(Boolean).join(" - ")}]`;
  const short = page.text.length > 600 ? await d.llm.text({ groupId, kind: "link", system: linkPrompt, user: `<page>\n${page.title}\n${page.text}\n</page>` }) : page.text;
  return `[Link: ${page.title} - ${cleanText(short)}]`;
}
