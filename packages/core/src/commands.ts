import { LEVELS } from "./settings.ts";

export type Command =
  | { name: "summarise"; range: { kind: "reply" } | { kind: "count"; count: number } | { kind: "hours"; hours: number } }
  | { name: "explain"; term: string }
  | { name: "level"; level: (typeof LEVELS)[number] | null }
  | { name: "length"; length: "short" | "normal" | "detailed" }
  | { name: "name"; value: string }
  | { name: "subscribe" } | { name: "stop" } | { name: "about" } | { name: "help" };

const SLASH = /^\/(summari[sz]e|explain|level|short|normal|detailed|name|subscribe|stop|about|help)\b/i;

/**
 * Reads a command. In a group the bot must be tagged or a slash command used, so normal chat that
 * starts with "explain" is left alone. `text` may still contain the @tag.
 */
export function parseCommand(text: string, ctx: { mentioned: boolean; isReply: boolean; dm: boolean }): Command | null {
  // Bidi marks surround mentions on some phones; tags are "@" plus digits.
  const t = text.replace(/[⁦-⁩‎‏]/g, "").replace(/@\d{5,}/g, " ").replace(/\s+/g, " ").trim();
  if (!ctx.dm && !ctx.mentioned && !SLASH.test(t)) return null;
  if (!t && ctx.mentioned) return ctx.isReply ? { name: "summarise", range: { kind: "reply" } } : { name: "help" };
  const m = /^\/?([a-z]+)(?:\s+(.*))?$/i.exec(t);
  const natural = () => parseNatural(t) ?? (ctx.dm ? { name: "help" as const } : null);
  if (!m) return natural();
  const word = m[1]!.toLowerCase();
  const arg = (m[2] ?? "").trim();
  switch (word) {
    case "summarise": case "summarize": case "summary":
      return { name: "summarise", range: parseRange(arg) };
    case "explain":
      // "explain" alone, or as a reply, means "what did I miss"; "explain CAC" is one term.
      return arg && !/^(this|it|please|pls|from here|everything|all)$/i.test(arg) ? { name: "explain", term: tidyTerm(arg) || arg.slice(0, 80) } : { name: "summarise", range: { kind: "reply" } };
    case "level": {
      const level = LEVELS.find((l) => l === arg.toLowerCase());
      return { name: "level", level: level ?? null };
    }
    case "short": case "normal": case "detailed":
      return { name: "length", length: word };
    case "name":
      return { name: "name", value: arg };
    case "subscribe": return { name: "subscribe" };
    case "stop": case "unsubscribe": return { name: "stop" };
    case "about": return { name: "about" };
    case "hi": case "hello": case "hey": case "help": case "start": return { name: "help" };
    default: return natural();
  }
}

/** Plain questions to the bot: "what is ROI, explain please", "summarise the last 50". Short ones only. */
function parseNatural(t: string): Command | null {
  if (/\b(summari[sz]e|summary|recap|catch me up|what did i miss)\b/i.test(t)) {
    const range = /\b(\d{1,5})\s*(hours?|hrs?|h)?\b/i.exec(t);
    return { name: "summarise", range: range ? parseRange(range[2] ? `${range[1]}h` : range[1]!) : { kind: "reply" } };
  }
  const q = /\b(?:what(?:'s|\u2019s|s| is| are| does)|who is|meaning of|define|explain)\s+(.+)$/i.exec(t)?.[1] ?? /^(.+?)\s+(?:means?\s+what|ko matlab|ka matlab|matlab)\b/i.exec(t)?.[1];
  const term = q ? tidyTerm(q) : "";
  return term && term.split(" ").length <= 5 ? { name: "explain", term } : null;
}

/** "ROI, explain please?" becomes "ROI". */
const tidyTerm = (s: string) => s.replace(/[?!"\u201c\u201d]|\p{Extended_Pictographic}|\ufe0f/gu, " ").replace(/\s+/g, " ").trim()
  .replace(/^(?:an?|the|meant by)\s+/i, "").replace(/(?:[\s,.]+(?:means?|explain|please|pls|plz|to me|for me|bro|it|what))+[\s,.]*$/i, "").trim().slice(0, 80);

function parseRange(arg: string): Extract<Command, { name: "summarise" }>["range"] {
  const hours = /^(\d{1,3})\s*(?:h|hr|hrs|hours?)$/i.exec(arg);
  if (hours) return { kind: "hours", hours: Math.min(Math.max(Number(hours[1]), 1), 168) };
  const n = /^(\d{1,5})$/.exec(arg);
  if (n && Number(n[1]) > 0) return { kind: "count", count: Number(n[1]) };
  return { kind: "reply" };
}

export const HELP_TEXT = `*How to catch up*
1. In the group, reply to the last message you read
2. Tag me and write *explain*
I'll send the summary here.

*Commands* (they work here too)
/summarise 100 - the last 100 messages
/summarise 8h - the last 8 hours
/explain CAC - explain one term
/level beginner, intermediate or expert
/short, /normal or /detailed
/name Ravi K - what I call you
/subscribe or /stop - the daily recap
/about - what I store`;

export const ABOUT_TEXT = "I save this group's messages and use an AI service (OpenAI) to summarise them. To catch up, reply to the last message you read, tag me and write *explain*. The answer comes to you privately, but the people who run this bot can read it too.";
