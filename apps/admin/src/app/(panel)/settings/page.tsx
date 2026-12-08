"use client";
import { useState } from "react";
import { Badge, Button, Card, Confirm, Empty, Field, Input, Loading, Note, Page, Select, Table, Toggle } from "@/components/ui";
import { api, useAction, useApi, when } from "@/lib/api";
import { useOwner } from "@/lib/me";
type Admin = { id: number; email: string; role: string; invited: boolean };
type Entry = { id: number; userEmail: string; action: string; detail: unknown; createdAt: string };
function Account() {
  const mode = useApi<{ private: boolean }>("/mode");
  const set = useAction();
  const unlink = useAction();
  const wipe = useAction();
  const [typed, setTyped] = useState("");
  if (!mode.data) return <Loading error={mode.error} />;
  return <>
    <Card title="Only me" hint="For when you link your own number. Messages from approved groups are saved, and you read summaries here. Nobody can use the bot on WhatsApp, and it never sends anything.">
      <Toggle label="Only me" checked={mode.data.private} onChange={(v) => { if (!set.busy) void set.run(() => api("/mode", "PATCH", { private: v }), v ? "On. Nothing will be sent on WhatsApp." : "Off. The bot answers people on WhatsApp again.").then(mode.reload); }} /><Note note={set.note} /></Card>
    <Card title="WhatsApp account" hint="Unlinks the current number and shows a new QR code on Overview. Saved messages and summaries stay.">
      <Confirm label="Remove WhatsApp account" sure="You'll need to scan a QR code again." disabled={unlink.busy} onYes={() => void unlink.run(() => api("/bot/unlink", "POST"), "Unlinking. The QR code appears on Overview in about 20 seconds.")} /><Note note={unlink.note} /></Card>
    <Card title="Delete all data" hint="Deletes every group, message, member, summary, link, cost and log entry for good. Admin logins and the linked WhatsApp account stay. Groups have to be approved again.">
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void wipe.run(() => api("/data/delete", "POST", { confirm: typed }), "Everything was deleted").then((ok) => { if (ok) setTyped(""); }); }}>
        <div className="w-52"><Field label="Type DELETE to confirm"><Input value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} /></Field></div><Button type="submit" kind="danger" disabled={typed !== "DELETE" || wipe.busy}>Delete all data</Button></form><Note note={wipe.note} /></Card></>;
}
function Owner() {
  const admins = useApi<Admin[]>("/admins");
  const log = useApi<Entry[]>("/audit");
  const { busy, note, run } = useAction();
  const done = () => { void admins.reload(); void log.reload(); };
  if (!admins.data || !log.data) return <Loading error={admins.error || log.error} />;
  return <>
    <Card title="Admins"><Table head={["Email", "Role", ""]}>{admins.data.map((a) => <tr key={a.id}><td>{a.email} {a.invited && <Badge tone="amber">Invited</Badge>}</td><td className="capitalize">{a.role}</td><td className="text-right"><Confirm label="Remove" sure="Remove?" disabled={busy} onYes={() => void run(() => api(`/admins/${a.id}`, "DELETE"), "Removed").then(done)} /></td></tr>)}</Table>
      <form className="mt-5 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const form = e.currentTarget; const f = new FormData(form); void run(() => api("/admins", "POST", { email: f.get("email"), role: f.get("role") }), "Invite sent").then((ok) => { if (ok) { form.reset(); done(); } }); }}>
        <div className="w-60"><Field label="Invite by email"><Input name="email" type="email" required /></Field></div><div className="w-52"><Field label="Role"><Select name="role"><option value="viewer">Viewer (can only look)</option><option value="owner">Owner</option></Select></Field></div><Button type="submit" kind="main" disabled={busy}>Invite</Button></form><Note note={note} /></Card>
    <Card title="Audit log">{!log.data.length ? <Empty>Nothing yet.</Empty> : <Table head={["When", "Who", "What", "Details"]}>{log.data.map((l) => <tr key={l.id}><td className="whitespace-nowrap">{when(l.createdAt)}</td><td>{l.userEmail}</td><td>{l.action}</td><td className="max-w-xs truncate text-soft">{l.detail ? JSON.stringify(l.detail) : ""}</td></tr>)}</Table>}</Card></>;
}
export default function Settings() {
  const owner = useOwner();
  return <Page title="Settings">{owner ? <><Account /><Owner /></> : <Card><Empty>Only owners can see this.</Empty></Card>}</Page>;
}
