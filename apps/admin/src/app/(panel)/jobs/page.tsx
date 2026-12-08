"use client";
import { Badge, Button, Card, Empty, Loading, Note, Page, Table } from "@/components/ui";
import { api, useAction, useApi, when } from "@/lib/api";
import { useOwner } from "@/lib/me";
type Q = { name: string; counts: Record<string, number>; failed: { id: string; type: string; error: string; at: number | null }[] };
const TITLE: Record<string, [string, string]> = { tasks: ["Summaries and recaps", "Writing answers with AI"], enrich: ["Media and links", "Turning voice notes, images and links into text"], outbox: ["Outgoing messages", "Waits here while the bot is disconnected"] };
export default function Jobs() {
  const { data, error, reload } = useApi<Q[]>("/jobs", 10_000);
  const { busy, note, run } = useAction();
  const owner = useOwner();
  if (!data) return <Loading error={error} />;
  const act = (q: string, id: string, a: string) => run(() => api(`/jobs/${q}/${encodeURIComponent(id)}/${a}`, "POST"), "Done").then(reload);
  return <Page title="Jobs"><Note note={note} />{data.map((q) => <Card key={q.name} title={TITLE[q.name]![0]} hint={TITLE[q.name]![1]}>
    <div className="flex flex-wrap gap-2"><Badge>{q.counts.waiting ?? 0} waiting</Badge><Badge>{q.counts.active ?? 0} running</Badge><Badge>{q.counts.delayed ?? 0} scheduled</Badge><Badge tone={q.counts.failed ? "red" : "gray"}>{q.counts.failed ?? 0} failed</Badge></div>
    {!q.failed.length ? <Empty>No failures.</Empty> : <div className="mt-4"><Table head={["When", "What", "Why", ""]}>{q.failed.map((j) => <tr key={j.id}><td className="whitespace-nowrap">{j.at ? when(j.at) : ""}</td><td>{j.type}</td><td className="max-w-md break-words">{j.error}</td><td className="whitespace-nowrap text-right">{owner && <><Button disabled={busy} onClick={() => void act(q.name, j.id, "retry")}>Retry</Button> <Button disabled={busy} onClick={() => void act(q.name, j.id, "remove")}>Remove</Button></>}</td></tr>)}</Table></div>}
  </Card>)}</Page>;
}
