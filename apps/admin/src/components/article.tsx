import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { SafeLink, toMarkdown } from "@/components/rich";
import "./article.css";

export type ArticleKind = "summary" | "recap" | "explain";
const KIND: Record<ArticleKind, string> = { summary: "What you missed", recap: "Daily recap", explain: "Explanation" };

/** A note the worker puts on the first line, in italics, such as "This covers the last 24 hours". */
export function splitNote(text: string) {
  const m = /^_([^_\n]+)_\n\n/.exec(text);
  return m ? { note: m[1]!, body: text.slice(m[0].length) } : { note: "", body: text };
}

/**
 * A summary laid out to read: kind, title, date, size and note, then the text.
 * The public link and the panel both use it, so an answer looks the same everywhere.
 */
export function Article({ kind, title, createdAt, messageCount, note = "", markdown, timezone, heading = "h2" }: {
  kind: ArticleKind; title: string; createdAt: string; messageCount?: number | null; note?: string; markdown: string; timezone?: string; heading?: "h1" | "h2";
}) {
  const date = new Intl.DateTimeFormat("en", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", ...(timezone && { timeZone: timezone }) }).format(new Date(createdAt));
  const minutes = Math.max(1, Math.round(markdown.split(/\s+/).length / 200));
  const Title = heading;
  return <>
    <header className="article-head">
      <p className="article-kind">{KIND[kind]}</p>
      <Title className="article-title">{title}</Title>
      <p className="article-meta">{date}</p>
      <p className="article-meta">{messageCount ? `${messageCount.toLocaleString("en")} ${messageCount === 1 ? "message" : "messages"}, ` : ""}{minutes} min read</p>
      {note && <p className="article-note">{note}</p>}
    </header>
    <article className="article" dir="auto">
      <Markdown remarkPlugins={[remarkGfm]} disallowedElements={["img"]} components={{
        a: ({ href, children }) => <SafeLink href={href}>{children}</SafeLink>,
        h1: ({ children }) => <h2>{children}</h2>,
        table: ({ children }) => <div className="table-scroll" tabIndex={0} role="region" aria-label="Table"><table>{children}</table></div>,
      }}>{toMarkdown(markdown)}</Markdown>
    </article>
  </>;
}
