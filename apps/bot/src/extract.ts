import { getContentType, normalizeMessageContent, type WAMessage, type WAMessageContent } from "baileys";
import { findLinks } from "@wa/core";
import type { MediaInfo, MessageType } from "@wa/db";

export type Extracted = { type: MessageType; text: string; media: MediaInfo | null; replyTo: string | null; mentions: string[]; forwarded: boolean };

const b64 = (k: Uint8Array | null | undefined) => (k ? Buffer.from(k).toString("base64") : undefined);
const s = (v: string | null | undefined) => v || undefined;

type Downloadable = { mediaKey?: Uint8Array | null; directPath?: string | null; url?: string | null; mimetype?: string | null; fileLength?: unknown };
const file = (m: Downloadable, extra: MediaInfo = {}): MediaInfo => JSON.parse(JSON.stringify({
  mediaKey: b64(m.mediaKey), directPath: s(m.directPath), url: s(m.url), mimetype: s(m.mimetype), bytes: Number(m.fileLength ?? 0) || undefined, ...extra,
})) as MediaInfo;

/** Turns a WhatsApp message into what we store, or null for things that aren't messages (reactions, stickers...). */
export function extract(raw: WAMessage["message"]): Extracted | null {
  if (!raw) return null;
  // View-once media is meant to disappear, so it isn't kept.
  if (raw.viewOnceMessage || raw.viewOnceMessageV2 || raw.viewOnceMessageV2Extension) return null;
  const content: WAMessageContent | undefined = normalizeMessageContent(raw);
  const kind = getContentType(content);
  if (!content || !kind) return null;
  const inner = content[kind] as { contextInfo?: { stanzaId?: string | null; mentionedJid?: string[] | null; isForwarded?: boolean | null } | null; viewOnce?: boolean } | string | null;
  if (typeof inner === "object" && inner?.viewOnce) return null;
  const ctx = typeof inner === "object" ? inner?.contextInfo : undefined;
  const base = { replyTo: ctx?.stanzaId ?? null, mentions: ctx?.mentionedJid ?? [], forwarded: Boolean(ctx?.isForwarded) };
  const make = (type: MessageType, text: string, media: MediaInfo | null = null): Extracted => ({ ...base, type, text, media });

  switch (kind) {
    case "conversation":
    case "extendedTextMessage": {
      const ext = content.extendedTextMessage;
      const text = content.conversation || ext?.text || "";
      const links = findLinks(text);
      const preview = ext?.title || ext?.description ? { preview: { title: ext.title ?? "", description: ext.description ?? "" } } : {};
      return text ? make("text", text, links.length ? { links, ...preview } : null) : null;
    }
    case "audioMessage": return make("voice", "", file(content.audioMessage!, { seconds: content.audioMessage!.seconds ?? 0 }));
    case "imageMessage": return make("image", content.imageMessage!.caption ?? "", file(content.imageMessage!));
    case "videoMessage":
      if (content.videoMessage!.gifPlayback) return null;
      return make("video", content.videoMessage!.caption ?? "", file(content.videoMessage!, { seconds: content.videoMessage!.seconds ?? 0 }));
    case "documentMessage": {
      const d = content.documentMessage!;
      return make("document", [d.fileName, d.caption !== d.fileName ? d.caption : ""].filter(Boolean).join(" - "), file(d, { fileName: d.fileName ?? "" }));
    }
    case "pollCreationMessage": case "pollCreationMessageV2": case "pollCreationMessageV3": {
      const p = content[kind]!;
      return make("poll", `${p.name ?? ""} (${(p.options ?? []).map((o) => o.optionName).filter(Boolean).join(" / ")})`);
    }
    case "locationMessage": case "liveLocationMessage": return make("location", content.locationMessage?.name ?? "");
    case "contactMessage": return make("contact", content.contactMessage!.displayName ?? "");
    default: return null;
  }
}
