"use client";
import { useEffect, useRef, useState } from "react";
import { GroupFilter } from "@/components/group-filter";
import { Badge, Button, Card, Chips, Confirm, Empty, Input, Loading, Note, Page, Select } from "@/components/ui";
import { api, useAction, useApi } from "@/lib/api";
import { useOwner } from "@/lib/me";
type Msg = { id: number; seq: number; group: string; sender: string; type: string; text: string; enrichedText: string | null; enrichmentStatus: string; canRetry: boolean; forwarded: boolean; edited: boolean; deleted: boolean; sentAt: string; replyTo: { seq: number; text: string } | null };
const TYPES: Record<string, [string, string]> = { text: ["Text", "Text"], link: ["Links", "Link"], voice: ["Voice notes", "Voice note"], image: ["Images", "Image"], video: ["Videos", "Video"], document: ["Documents", "Document"], poll: ["Polls", "Poll"], location: ["Locations", "Location"], contact: ["Contacts", "Contact"], other: ["Other", "Other"], command: ["Bot commands", "Bot command"] };
const dayOf = (d: string) => new Date(d).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
const timeOf = (d: string) => new Date(d).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export default function Messages() {
  const [group, setGroup] = useState("");
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [sort, setSort] = useState("newest");
  const [rows, setRows] = useState<Msg[] | null>(null);
  const [shownSort, setShownSort] = useState("newest");
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const { busy, note, run } = useAction();
  const owner = useOwner();
  useEffect(() => { const t = setTimeout(() => setQ(typed.trim()), 250); return () => clearTimeout(t); }, [typed]);
  const base = { ...(group && { groupId: group }), ...(q && { q }) };
  const { data: types, reload: recount } = useApi<{ type: string; n: number }[]>(`/messages/types?${new URLSearchParams(base)}`);
  const query = new URLSearchParams({ ...base, sort, ...(type && { type }) }).toString();
  const current = useRef(query);
  current.current = query;
  const load = (offset: number) => api<Msg[]>(`/messages?${query}&offset=${offset}`).then((r) => {
    if (current.current !== query) return; // the filters changed meanwhile
    // Messages arriving between pages shift the list, so skip any we already have.
    setRows((old) => offset && old ? [...old, ...r.filter((x) => !old.some((o) => o.id === x.id))] : r);
    setShownSort(sort); setMore(r.length === 50); setError("");
  }).catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);
  const total = types?.reduce((t, x) => t + x.n, 0);
  const shown = [...(types ?? [])];
  if (type && !shown.some((t) => t.type === type)) shown.push({ type, n: 0 });
  const heading = (m: Msg) => shownSort === "type" ? TYPES[m.type]![0] : dayOf(m.sentAt);
  const remove = (m: Msg) => void run(() => api(`/messages/${m.id}`, "DELETE"), "Deleted").then((ok) => { if (ok) { setRows((r) => r!.filter((x) => x.id !== m.id)); void recount(); } });
  return <Page title="Messages">
    <div className="space-y-3">
      <div className="flex flex-wrap gap-3"><Input aria-label="Search" type="search" placeholder="Search messages" className="sm:max-w-72" value={typed} onChange={(e) => setTyped(e.target.value)} />
        <div className="flex w-full gap-3 sm:w-auto"><GroupFilter value={group} onChange={setGroup} />
          <Select aria-label="Sort" className="max-w-44" value={sort} onChange={(e) => setSort(e.target.value)}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="type">By type</option></Select></div></div>
      <Chips label="Type" value={type} onChange={setType} options={[{ value: "", label: "All", ...(total !== undefined && { count: total }) }, ...shown.map((t) => ({ value: t.type, label: TYPES[t.type]![0], count: t.n }))]} />
    </div>
    <Note note={note} />{rows && error && <Note note={{ ok: false, text: error }} />}
    {!rows ? <Loading error={error} /> : !rows.length ? <Card><Empty>{q || type ? "Nothing matches." : "No messages yet. They appear here once a group is approved."}</Empty></Card> : <Card><ul>{rows.map((m, i) => {
      const prev = rows[i - 1];
      const head = !prev || heading(prev) !== heading(m);
      return <li key={m.id} className={i ? "border-t border-line" : ""}>
        {head && <h2 className={`text-sm font-medium text-accent ${i ? "pt-5" : ""}`}>{heading(m)}</h2>}
        <div className="py-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"><b className="font-medium">{m.sender}</b><span className="text-soft">{shownSort === "type" ? `${dayOf(m.sentAt)}, ` : ""}{timeOf(m.sentAt)}{group ? "" : `, ${m.group}`}</span>{!["text", "link"].includes(m.type) && <Badge>{TYPES[m.type]![1]}</Badge>}{m.forwarded && <Badge>Forwarded</Badge>}{m.edited && <Badge>Edited</Badge>}{m.deleted && <Badge tone="red">Deleted in WhatsApp</Badge>}{m.enrichmentStatus === "pending" && <Badge tone="amber">Processing</Badge>}{m.enrichmentStatus === "failed" && <Badge tone="red">Couldn&apos;t read</Badge>}{m.enrichmentStatus === "skipped" && <Badge>Not read by AI</Badge>}</div>
          {m.replyTo && <p className="mt-1.5 truncate rounded-md bg-hover px-2.5 py-1 text-sm text-soft">{m.replyTo.text || `Message #${m.replyTo.seq}`}</p>}
          {m.text && <p className="mt-1 whitespace-pre-wrap break-words" dir="auto">{m.text}</p>}
          {m.enrichedText && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-soft" dir="auto">{m.enrichedText}</p>}
          {owner && <details className="mt-1 text-sm"><summary className="w-fit py-0.5 text-xs text-soft">Actions</summary><div className="mt-2 flex flex-wrap gap-2">{m.canRetry && <Button disabled={busy} onClick={() => void run(() => api(`/messages/${m.id}/retry`, "POST"), "Trying again")}>Read it with AI</Button>}<Confirm label="Delete" sure="Delete for good?" disabled={busy} onYes={() => remove(m)} /></div></details>}
        </div></li>;
    })}</ul>{more && <div className="mt-4 text-center"><Button onClick={() => void load(rows.length)}>Load more</Button></div>}</Card>}
  </Page>;
}
