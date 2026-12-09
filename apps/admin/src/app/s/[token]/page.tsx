import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Article } from "@/components/article";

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
  const until = new Intl.DateTimeFormat("en", { day: "numeric", month: "long", year: "numeric", timeZone: p.timezone }).format(new Date(p.expiresAt));
  return <div className="article-page"><main className="article-wrap">
    <Article heading="h1" kind={p.kind} title={p.group} createdAt={p.createdAt} messageCount={p.messageCount} note={p.note} markdown={p.markdown} timezone={p.timezone} />
    <footer>Written by AI from the group chat, so details can be wrong. Anyone with this link can read it until {until}.</footer>
  </main></div>;
}
