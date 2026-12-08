import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { SafeLink } from "@/components/rich";
import "./article.css";

type Summary = { group: string; kind: "summary" | "recap"; markdown: string; note: string; messageCount: number; createdAt: string; expiresAt: string; timezone: string };

// Says nothing about the group: this is what shows if someone forwards the link.
export const metadata: Metadata = { title: "Chat summary", description: "A private summary", robots: { index: false, follow: false } };

async function load(token: string): Promise<Summary> {
  if (!/^[\w-]{10,64}$/.test(token)) notFound();
  const base = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";
  const res = await fetch(`${base}/v1/pages/${token}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (res.status === 404) notFound();
  if (!res.ok) throw new Error(`The API answered ${res.status}`);
  return (await res.json()) as Summary;
}

export default async function SummaryPage({ params }: { params: Promise<{ token: string }> }) {
  const p = await load((await params).token);
  const date = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en", { ...o, timeZone: p.timezone }).format(new Date(d));
  const minutes = Math.max(1, Math.round(p.markdown.split(/\s+/).length / 200));
  return <div className="article-page"><main className="article-wrap">
    <header>
      <p className="article-kind">{p.kind === "recap" ? "Daily recap" : "What you missed"}</p>
      <h1>{p.group}</h1>
      <p className="article-meta">{date(p.createdAt, { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" })}</p>
      <p className="article-meta">{p.messageCount.toLocaleString("en")} {p.messageCount === 1 ? "message" : "messages"}, {minutes} min read</p>
      {p.note && <p className="article-note">{p.note}</p>}
    </header>
    <article className="article" dir="auto">
      <Markdown remarkPlugins={[remarkGfm]} disallowedElements={["img"]} components={{
        a: ({ href, children }) => <SafeLink href={href}>{children}</SafeLink>,
        h1: ({ children }) => <h2>{children}</h2>,
        table: ({ children }) => <div className="table-scroll" tabIndex={0} role="region" aria-label="Table"><table>{children}</table></div>,
      }}>{p.markdown}</Markdown>
    </article>
    <footer>Written by AI from the group chat, so details can be wrong. Anyone with this link can read it until {date(p.expiresAt, { day: "numeric", month: "long", year: "numeric" })}.</footer>
  </main></div>;
}
