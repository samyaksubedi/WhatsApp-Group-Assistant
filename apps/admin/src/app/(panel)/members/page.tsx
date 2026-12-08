"use client";
import { useState } from "react";
import { GroupFilter } from "@/components/group-filter";
import { Badge, Button, Card, Confirm, Empty, Field, Input, Loading, Note, Page, Select, Table } from "@/components/ui";
import { api, useAction, useApi, when } from "@/lib/api";
import { useOwner } from "@/lib/me";
type M = { id: number; name: string; source: string; customName: string | null; username: string | null; pn: string | null; lid: string | null; level: string | null; subscribed: boolean; active: boolean; group: string };
const SOURCE: Record<string, string> = { custom: "Set by hand", profile: "WhatsApp profile", business: "Business name", username: "Username", alias: "No name found" };

function Editor({ m, close }: { m: M; close: () => void }) {
  const { data: names } = useApi<{ name: string; seenAt: string }[]>(`/members/${m.id}/names`);
  const { busy, note, run } = useAction();
  const [name, setName] = useState(m.customName ?? "");
  const [level, setLevel] = useState(m.level ?? "");
  return <Card title={m.name}><div className="grid gap-4 sm:grid-cols-2">
    <Field label="Name" hint="Leave empty to use their WhatsApp name"><Input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} /></Field>
    <Field label="Level"><Select value={level} onChange={(e) => setLevel(e.target.value)}><option value="">Group default</option><option value="beginner">Beginner</option><option value="intermediate">Intermediate</option><option value="expert">Expert</option></Select></Field></div>
    <p className="mt-4 text-sm text-soft">WhatsApp ids: {[m.pn, m.lid].filter(Boolean).join(", ")}</p>
    {!!names?.length && <p className="mt-1 text-sm text-soft">Past names: {names.map((n) => `${n.name} (${when(n.seenAt)})`).join(", ")}</p>}
    <div className="mt-4 flex flex-wrap items-center gap-3"><Button kind="main" disabled={busy} onClick={() => void run(() => api(`/members/${m.id}`, "PATCH", { customName: name || null, level: level || null })).then((ok) => ok && close())}>Save</Button><Button onClick={close}>Cancel</Button>
      <Confirm label="Erase their data" sure="Delete all their messages for good?" disabled={busy} onYes={() => void run(() => api(`/members/${m.id}/data`, "DELETE")).then((ok) => ok && close())} /><Note note={note} /></div></Card>;
}
export default function Members() {
  const [group, setGroup] = useState("");
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<M | null>(null);
  const { data, error, reload } = useApi<M[]>(`/members?${new URLSearchParams({ ...(group && { groupId: group }), ...(q && { q }) })}`);
  const owner = useOwner();
  return <Page title="Members"><div className="flex flex-wrap gap-3"><GroupFilter value={group} onChange={setGroup} /><Input aria-label="Search" placeholder="Search names, usernames or numbers" className="max-w-60" value={q} onChange={(e) => setQ(e.target.value)} /></div>
    {edit && <Editor key={edit.id} m={edit} close={() => { setEdit(null); void reload(); }} />}
    {!data ? <Loading error={error} /> : <Card>{!data.length ? <Empty>Nobody found.</Empty> : <Table head={["Name", "Name from", "Phone or username", "Group", "Level", "Recap", ""]}>{data.map((m) => <tr key={`${m.id}-${m.group}`}>
      <td className="font-medium">{m.name}</td><td className="text-soft">{SOURCE[m.source]}</td><td className="whitespace-nowrap">{m.pn ? `+${m.pn.split("@")[0]}` : m.username ? `@${m.username}` : "Hidden"}</td><td>{m.group} {!m.active && <Badge>Left</Badge>}</td><td className="capitalize">{m.level ?? "Default"}</td><td>{m.subscribed && <Badge tone="green">Yes</Badge>}</td>
      <td className="text-right">{owner && <Button onClick={() => { setEdit(m); scrollTo({ top: 0 }); }}>Edit</Button>}</td></tr>)}</Table>}</Card>}
  </Page>;
}
