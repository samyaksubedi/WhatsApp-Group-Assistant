/** Removes control and invisible formatting characters, keeping newlines. */
export const cleanText = (s: string) => s.replace(/\t/g, " ").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, "");

/** Names are chosen by strangers and end up in prompts: one short line, no brackets. */
export const cleanName = (s: string) => cleanText(s).replace(/[\n[\]<>{}#:*_~`]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);

export type NamedMember = { id: number; lid: string | null; pn: string | null; pushName: string | null; verifiedName: string | null; customName: string | null; username?: string | null };

export function nameOf(m: NamedMember): { name: string; source: "custom" | "profile" | "business" | "username" | "alias" } {
  for (const [raw, source] of [[m.customName, "custom"], [m.pushName, "profile"], [m.verifiedName, "business"]] as const) {
    const name = raw ? cleanName(raw) : "";
    if (name) return { name, source };
  }
  if (m.username) return { name: `@${m.username}`, source: "username" };
  const digits = m.pn?.split("@")[0];
  return { name: digits ? `Member ••${digits.slice(-4)}` : `Member ${m.id}`, source: "alias" };
}

/** A name per member, with something extra when two people share one. */
export function uniqueNames(list: NamedMember[]): Map<number, string> {
  const seen = new Map<string, number>();
  for (const m of list) {
    const n = nameOf(m).name.toLowerCase();
    seen.set(n, (seen.get(n) ?? 0) + 1);
  }
  return new Map(list.map((m) => {
    const { name } = nameOf(m);
    if (seen.get(name.toLowerCase()) === 1) return [m.id, name];
    const digits = m.pn?.split("@")[0];
    return [m.id, `${name} (${digits ? `••${digits.slice(-4)}` : m.id})`];
  }));
}

export type ChatLine = {
  msg: { seq: number; text: string; enrichedText: string | null; type: string; forwarded: boolean };
  member: NamedMember | null; parentSeq: number | null; parentMember: NamedMember | null;
};
const PLACEHOLDER: Record<string, string> = { voice: "[Voice note, not transcribed]", image: "[Image, not described]", video: "[Video, not transcribed]", document: "[Document, not read]", poll: "[Poll]", location: "[Location]", contact: "[Contact]", other: "[Unsupported message]" };

/** The chat as the model sees it, with reply threads visible. */
export function formatChat(lines: ChatLine[], names: Map<number, string>, maxChars = 120_000): string {
  const perMessage = Math.max(200, Math.min(2500, Math.floor(maxChars / Math.max(lines.length, 1))));
  const who = (m: NamedMember | null) => (m ? names.get(m.id) ?? nameOf(m).name : "Unknown");
  return lines.map(({ msg, member, parentSeq, parentMember }) => {
    const reply = parentSeq ? ` (replying to #${parentSeq} ${who(parentMember)})` : "";
    const body = [msg.forwarded ? "[forwarded]" : "", msg.enrichedText ?? (msg.type === "text" ? "" : PLACEHOLDER[msg.type] ?? ""), msg.text].filter(Boolean).join(" ");
    // One line per message, so nobody can fake a "[#12] Priya:" line inside their own text.
    const flat = cleanText(body).replace(/\s*[\n\u2028\u2029]\s*/g, " / ").trim();
    return `[#${msg.seq}] ${who(member)}${reply}: ${flat.length > perMessage ? `${flat.slice(0, perMessage)}…` : flat}`;
  }).join("\n");
}

/** WhatsApp messages: split long text at paragraph or line breaks. */
export function splitMessage(text: string, max = 3500): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const slice = rest.slice(0, max);
    const cut = [slice.lastIndexOf("\n\n"), slice.lastIndexOf("\n"), slice.lastIndexOf(" ")].find((i) => i > max / 2) ?? max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Models drift into Markdown; WhatsApp uses *single* asterisks and has no headings. */
export const toWhatsApp = (s: string) => s
  .replace(/^#{1,6}\s+(.+)$/gm, (_, h: string) => `*${h.replace(/\*/g, "")}*`)
  .replace(/\*\*(.+?)\*\*/g, "*$1*")
  .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1 ($2)")
  .trim();

export const findLinks = (text: string) => [...new Set((text.match(/https?:\/\/[^\s<>"']+/gi) ?? []).map((u) => u.replace(/[.,;:!?)\]}]+$/, "")))].filter((u) => URL.canParse(u)).slice(0, 3);
