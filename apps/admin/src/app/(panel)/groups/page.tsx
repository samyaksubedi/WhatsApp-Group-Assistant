"use client";
import Link from "next/link";
import { Badge, Button, Card, Empty, Loading, Note, Page, Table } from "@/components/ui";
import { api, useAction, useApi } from "@/lib/api";
import { useOwner } from "@/lib/me";
type Row = { id: number; name: string; status: "pending" | "active" | "paused"; messages: number; members: number };
export default function Groups() {
  const { data, error, reload } = useApi<Row[]>("/groups", 15_000);
  const { busy, note, run } = useAction();
  const owner = useOwner();
  if (!data) return <Loading error={error} />;
  return <Page title="Groups"><Card><Note note={note} />
    {!data.length ? <Empty>No groups yet. Add the bot&apos;s number to your WhatsApp group and it appears here.</Empty> :
      <Table head={["Group", "Status", "Members", "Messages", ""]}>{data.map((g) => <tr key={g.id}>
        <td><Link href={`/groups/${g.id}`} className="font-medium hover:underline">{g.name}</Link></td>
        <td><Badge tone={g.status === "active" ? "green" : g.status === "pending" ? "amber" : "gray"}>{g.status === "active" ? "On" : g.status === "pending" ? "Needs approval" : "Off"}</Badge></td>
        <td>{g.members}</td><td>{g.messages}</td>
        <td className="text-right">{owner && g.status === "pending" && <Button kind="main" disabled={busy} onClick={() => void run(() => api(`/groups/${g.id}`, "PATCH", { status: "active" }), `${g.name} is on`).then(reload)}>Approve</Button>}</td>
      </tr>)}</Table>}
  </Card></Page>;
}
