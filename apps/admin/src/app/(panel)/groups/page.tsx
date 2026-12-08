"use client";
import Link from "next/link";
import { useState } from "react";
import { Button, Card, Empty, Input, Loading, Note, Page } from "@/components/ui";
import { api, useAction, useApi } from "@/lib/api";
import { useOwner } from "@/lib/me";
type Row = { id: number; name: string; status: "pending" | "active" | "paused"; messages: number; members: number };
const count = (n: number, what: string) => `${n.toLocaleString()} ${what}${n === 1 ? "" : "s"}`;

export default function Groups() {
  const { data, error, reload } = useApi<Row[]>("/groups", 15_000);
  const { busy, note, run } = useAction();
  const [q, setQ] = useState("");
  const owner = useOwner();
  if (!data) return <Loading error={error} />;
  const linked = data.filter((g) => g.status === "active");
  const rest = data.filter((g) => g.status !== "active");
  const found = rest.filter((g) => g.name.toLowerCase().includes(q.trim().toLowerCase()));
  const set = (g: Row, on: boolean) => void run(() => api(`/groups/${g.id}`, "PATCH", { status: on ? "active" : "paused" }), on ? `${g.name} is linked` : `${g.name} is no longer linked`).then(reload);
  const list = (rows: Row[]) => <ul className="divide-y divide-line">{rows.map((g) => {
    const on = g.status === "active";
    return <li key={g.id} className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0"><Link href={`/groups/${g.id}`} className="block truncate font-medium hover:underline" dir="auto">{g.name}</Link>
        {(on || g.messages > 0) && <p className="text-sm text-soft">{on && `${count(g.members, "member")}, `}{count(g.messages, "saved message")}</p>}</div>
      {owner && <Button className="shrink-0" kind={on ? "plain" : "main"} aria-label={`${on ? "Unlink" : "Link"} ${g.name}`} disabled={busy} onClick={() => set(g, !on)}>{on ? "Unlink" : "Link"}</Button>}
    </li>;
  })}</ul>;
  return <Page title="Groups">
    <Note note={note} />
    <Card title={`Linked (${linked.length})`} hint="Messages in these groups are saved and can be summarised.">{linked.length ? list(linked) : <Empty>None yet. Link a group below.</Empty>}</Card>
    <Card title={`Not linked (${rest.length})`} hint="Nothing is read or saved from these.">
      {!rest.length ? <Empty>{data.length ? "Every group is linked." : "Groups the linked WhatsApp number is in appear here."}</Empty> : <>
        {rest.length > 8 && <Input aria-label="Search groups" type="search" placeholder="Search groups" className="mb-2" value={q} onChange={(e) => setQ(e.target.value)} />}
        {found.length ? list(found) : <Empty>Nothing matches.</Empty>}</>}
    </Card>
  </Page>;
}
