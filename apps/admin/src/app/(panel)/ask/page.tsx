"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Article, splitNote } from "@/components/article";
import { Share } from "@/components/share";
import { Button, Card, Chips, Empty, Field, Input, Loading, Page, Select } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { useOwner } from "@/lib/me";

type Group = { id: number; name: string; status: string; messages: number };
type Range = "new" | "50" | "200" | "8h" | "today" | "custom";
type Answer = { answerId: number; kind: "summary" | "recap" | "explain"; text: string; group: string; createdAt: string; startSeq: number | null; endSeq: number | null };
type Result = { done: boolean; message?: string } & Partial<Answer>;
const RANGES: { value: Range; label: string }[] = [{ value: "new", label: "New since last time" }, { value: "50", label: "Last 50 messages" }, { value: "200", label: "Last 200" }, { value: "8h", label: "Last 8 hours" }, { value: "today", label: "Today" }, { value: "custom", label: "Other" }];

function rangeOf(r: Range, custom: number) {
  if (r === "new") return { kind: "new" };
  if (r === "8h") return { kind: "hours", hours: 8 };
  if (r === "today") return { kind: "hours", hours: Math.max((Date.now() - new Date().setHours(0, 0, 0, 0)) / 3_600_000, 0.01) };
  return { kind: "count", count: r === "custom" ? custom : Number(r) };
}

/** The answer, laid out like its public page, with the button to share it. */
function Answered({ title, a }: { title: string; a: Answer }) {
  const { note, body } = splitNote(a.text);
  return <div className="space-y-3">
    <div className="article-card"><Article kind={a.kind} title={a.kind === "explain" ? title : a.group} createdAt={a.createdAt} note={note} markdown={body}
      messageCount={a.startSeq !== null && a.endSeq !== null ? a.endSeq - a.startSeq + 1 : null} /></div>
    {a.kind !== "explain" && <Card><Share key={a.answerId} answerId={a.answerId} /></Card>}
  </div>;
}

export default function Ask() {
  const { data: all, error } = useApi<Group[]>("/groups");
  const owner = useOwner();
  const [picked, setPicked] = useState("");
  const [range, setRange] = useState<Range>("new");
  const [custom, setCustom] = useState(100);
  const [level, setLevel] = useState("intermediate");
  const [length, setLength] = useState("normal");
  const [term, setTerm] = useState("");
  const [busy, setBusy] = useState<"" | "summarise" | "explain">("");
  const [result, setResult] = useState<{ title: string; message?: string; answer?: Answer } | null>(null);
  const gone = useRef(false);
  const out = useRef<HTMLDivElement>(null);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  useEffect(() => { if (result) out.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }, [result]);
  if (!all) return <Loading error={error} />;
  const groups = all.filter((g) => g.status !== "pending");
  const group = groups.find((g) => String(g.id) === picked) ?? groups[0];
  if (!owner) return <Page title="Summarise"><Card><Empty>Only owners can ask for summaries.</Empty></Card></Page>;
  if (!group) return <Page title="Summarise"><Card><Empty>No groups yet. <Link href="/groups" className="text-accent hover:underline">Link one</Link> and its new messages can be summarised here.</Empty></Card></Page>;

  async function ask(type: "summarise" | "explain", title: string, body: object) {
    setBusy(type); setResult(null);
    try {
      const { id } = await api<{ id: string }>("/ask", "POST", { type, groupId: group!.id, level, length, ...body });
      const until = Date.now() + 4 * 60_000;
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500));
        if (gone.current) return;
        const r = await api<Result>(`/ask/${id}`);
        if (r.done) return setResult({ title, ...(r.answerId ? { answer: r as Answer } : { message: r.message }) });
        if (Date.now() > until) return setResult({ title, message: "This is taking longer than usual. It will show up in Answers when it's ready." });
      }
    } catch (e) {
      if (!gone.current) setResult({ title, message: (e as Error).message });
    } finally { if (!gone.current) setBusy(""); }
  }

  const badCustom = range === "custom" && !(Number.isInteger(custom) && custom >= 1);
  return <Page title="Summarise">
    <Card>
      <div className="space-y-4">
        <Field label="Group"><Select value={group.id} onChange={(e) => setPicked(e.target.value)}>{groups.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.messages} messages)</option>)}</Select></Field>
        <div><p className="mb-1 text-sm font-medium">What to summarise</p><Chips label="What to summarise" options={RANGES} value={range} onChange={setRange} /></div>
        {range === "custom" && <Field label="How many messages"><Input type="number" min={1} value={custom || ""} onChange={(e) => setCustom(Number(e.target.value))} /></Field>}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Length"><Select value={length} onChange={(e) => setLength(e.target.value)}><option value="short">Short</option><option value="normal">Normal</option><option value="detailed">Detailed</option></Select></Field>
          <Field label="Level"><Select value={level} onChange={(e) => setLevel(e.target.value)}><option value="beginner">Beginner</option><option value="intermediate">Intermediate</option><option value="expert">Expert</option></Select></Field>
        </div>
        <Button kind="main" className="w-full sm:w-auto" disabled={Boolean(busy) || badCustom} onClick={() => void ask("summarise", group.name, { range: rangeOf(range, custom) })}>{busy === "summarise" ? "Summarising…" : "Summarise"}</Button>
      </div>
    </Card>
    <Card title="Explain a word">
      <form className="flex gap-3" onSubmit={(e) => { e.preventDefault(); if (term.trim()) void ask("explain", term.trim(), { term: term.trim() }); }}>
        <Input aria-label="Word to explain" placeholder="For example, ROI" maxLength={80} value={term} onChange={(e) => setTerm(e.target.value)} />
        <Button type="submit" className="shrink-0" disabled={Boolean(busy) || !term.trim()}>{busy === "explain" ? "Explaining…" : "Explain"}</Button>
      </form>
    </Card>
    <div ref={out} aria-live="polite" className="scroll-mb-28">{result && (result.answer ? <Answered title={result.title} a={result.answer} /> : <Card title={result.title}><p className="text-sm text-soft">{result.message}</p></Card>)}</div>
    <p className="text-sm text-soft">Only admins see these. They&apos;re also saved in <Link href="/answers" className="text-accent hover:underline">Answers</Link>.</p>
  </Page>;
}
