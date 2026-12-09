"use client";
import { useEffect, useRef, useState } from "react";
import { Article, splitNote } from "@/components/article";
import { GroupFilter } from "@/components/group-filter";
import { Rich } from "@/components/rich";
import { Share, type Shared } from "@/components/share";
import { Badge, Button, Card, Chips, Confirm, Empty, Input, Loading, Note, Page } from "@/components/ui";
import { api, useAction, useApi, when } from "@/lib/api";
import { useOwner } from "@/lib/me";
type Tab = "" | "summary" | "explain" | "recap" | "links" | "notes";
type Answer = { id: number; kind: "summary" | "explain" | "recap"; term: string | null; level: string; text: string; group: string; reader: string | null; createdAt: string; startSeq: number | null; endSeq: number | null; share: Shared | null };
type Data = { blocks: { id: number; group: string; startSeq: number; endSeq: number; text: string; createdAt: string }[]; pages: { id: number; token: string; group: string; kind: string; reader: string | null; createdAt: string; expiresAt: string }[] };
const KIND = { summary: "Summary", explain: "Explanation", recap: "Recap" };

function title(a: Answer) {
  const who = <b className="font-medium">{a.reader ?? "An admin"}</b>;
  if (a.kind === "explain") return <>{who} asked about <b className="font-medium">{a.term}</b></>;
  if (a.kind === "recap") return a.reader ? <>Test recap for {who}</> : <>Recap of <b className="font-medium">{a.group}</b></>;
  return <>{who} asked for a summary</>;
}

/** An answer opened up, laid out like its public page. */
function Read({ a }: { a: Answer }) {
  const { note, body } = splitNote(a.text);
  return <div className="article-card"><Article kind={a.kind} title={a.kind === "explain" ? a.term ?? "" : a.group} createdAt={a.createdAt} note={note} markdown={body}
    messageCount={a.startSeq !== null && a.endSeq !== null ? a.endSeq - a.startSeq + 1 : null} /></div>;
}

function List({ kind, group, q }: { kind: string; group: string; q: string }) {
  const [rows, setRows] = useState<Answer[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const query = new URLSearchParams({ ...(kind && { kind }), ...(group && { groupId: group }), ...(q && { q }) }).toString();
  const current = useRef(query);
  current.current = query;
  const load = (before?: number) => api<Answer[]>(`/answers?${query}${before ? `&before=${before}` : ""}`).then((r) => {
    if (current.current !== query) return; // the filters changed meanwhile
    setRows((old) => before && old ? [...old, ...r] : r); setMore(r.length === 50); setError("");
  }).catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);
  if (!rows) return <Loading error={error} />;
  if (!rows.length) return <Card><Empty>{q ? "Nothing matches." : "Nothing yet. Every summary and explanation the bot sends shows up here."}</Empty></Card>;
  return <Card>{error && <Note note={{ ok: false, text: error }} />}<ul className="divide-y divide-line">{rows.map((a) => <li key={a.id}><details className="group py-3"><summary className="list-none [&::-webkit-details-marker]:hidden">
    <div className="flex items-start justify-between gap-3"><span>{title(a)}</span><Badge tone={a.kind === "explain" ? "amber" : a.kind === "recap" ? "green" : "gray"}>{KIND[a.kind]}</Badge></div>
    <p className="text-sm text-soft">{when(a.createdAt)}, {a.group}, {a.level} level{a.startSeq !== null && a.endSeq !== null ? `, messages #${a.startSeq} to #${a.endSeq}` : ""}</p>
    <p className="mt-1.5 line-clamp-2 text-sm group-open:hidden" dir="auto">{a.text.replace(/[*#_]/g, "")}</p>
    <span className="mt-1 block text-sm text-accent group-open:hidden">Read it all</span><span className="mt-1 hidden text-sm text-accent group-open:block">Close</span>
  </summary><div className="mt-3"><Read a={a} /></div>{a.kind !== "explain" && <div className="mt-3"><Share answerId={a.id} shared={a.share} /></div>}</details></li>)}</ul>
    {more && <div className="mt-4 text-center"><Button onClick={() => void load(rows.at(-1)!.id)}>Load older</Button></div>}</Card>;
}

function Extras({ tab, group }: { tab: "links" | "notes"; group: string }) {
  const { data, error, reload } = useApi<Data>(`/summaries${group ? `?groupId=${group}` : ""}`);
  const { busy, note, run } = useAction();
  const owner = useOwner();
  const item = "border-b border-line py-3 last:border-0";
  if (!data) return <Loading error={error} />;
  if (tab === "links") return <><Note note={note} /><Card title="Links" hint="Web pages sent to people or shared from the panel. Anyone with the link can read it until it expires or you turn it off.">{!data.pages.length ? <Empty>No links yet. Choose &quot;A link to a web page&quot; in a group&apos;s settings.</Empty> : data.pages.map((p) => <div key={p.id} className={`${item} flex flex-wrap items-center justify-between gap-3`}>
    <div className="min-w-0"><a href={`/s/${p.token}`} target="_blank" rel="noreferrer" className="font-medium hover:underline">{p.kind === "recap" ? "Recap" : p.reader ? `Summary for ${p.reader}` : "Shared summary"}, {p.group}</a><p className="text-sm text-soft">{when(p.createdAt)}, works until {when(p.expiresAt)}</p></div>
    {owner && <Confirm label="Turn off" sure="The link stops working for good." disabled={busy} onYes={() => void run(() => api(`/pages/${p.id}`, "DELETE"), "Turned off").then(reload)} />}</div>)}</Card></>;
  return <><Note note={note} /><Card title="Saved notes" hint="The bot's own notes on long stretches of chat, reused to keep costs low. Nobody is sent these.">{!data.blocks.length ? <Empty>None yet. They&apos;re written when someone asks for a long summary.</Empty> : data.blocks.map((b) => <details key={b.id} className={item}><summary>{b.group}, #{b.startSeq} to #{b.endSeq}, {when(b.createdAt)}</summary><div className="mt-2"><Rich text={b.text} /></div>{owner && <Button className="mt-3" disabled={busy} onClick={() => void run(() => api(`/blocks/${b.id}`, "DELETE"), "It'll be rewritten the next time it's needed").then(reload)}>Regenerate</Button>}</details>)}</Card></>;
}

export default function Answers() {
  const [group, setGroup] = useState("");
  const [tab, setTab] = useState<Tab>("");
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => { const t = setTimeout(() => setQ(typed.trim()), 250); return () => clearTimeout(t); }, [typed]);
  const extras = tab === "links" || tab === "notes";
  return <Page title="Answers"><div className="space-y-3">
    <div className="flex flex-wrap gap-3">{!extras && <Input aria-label="Search" type="search" placeholder="Search by person, term or text" className="sm:max-w-72" value={typed} onChange={(e) => setTyped(e.target.value)} />}<GroupFilter value={group} onChange={setGroup} /></div>
    <Chips<Tab> label="Show" value={tab} onChange={setTab} options={[{ value: "", label: "All" }, { value: "summary", label: "Summaries" }, { value: "explain", label: "Explanations" }, { value: "recap", label: "Recaps" }, { value: "links", label: "Links" }, { value: "notes", label: "Saved notes" }]} /></div>
    {extras ? <Extras tab={tab} group={group} /> : <List kind={tab} group={group} q={q} />}
  </Page>;
}
