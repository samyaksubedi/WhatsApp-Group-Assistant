"use client";
import { Card, Empty, Loading, Page, Table } from "@/components/ui";
import { money, useApi } from "@/lib/api";
type Row = { day: string; group: string | null; kind: string; calls: number; cost: number };
const KINDS = ["text", "voice", "image", "video", "document", "link"];
export default function Costs() {
  const { data, error } = useApi<Row[]>("/costs");
  if (!data) return <Loading error={error} />;
  const days = [...new Map(data.map((r) => [`${r.day}|${r.group}`, r])).values()];
  const sum = (rows: Row[]) => rows.reduce((t, r) => t + r.cost, 0);
  return <Page title="Costs"><Card title={`${money(sum(data))} in the last 30 days`} hint="Estimated from the prices in the server's settings. OpenAI's dashboard has the exact bill; set a hard monthly limit there.">
    {!data.length ? <Empty>Nothing spent yet.</Empty> : <Table head={["Day", "Group", "Text", "Voice", "Images", "Video", "Documents", "Links", "Total"]}>{days.map((d) => {
      const rows = data.filter((r) => r.day === d.day && r.group === d.group);
      return <tr key={`${d.day}|${d.group}`} className="tabular-nums"><td className="whitespace-nowrap">{d.day}</td><td>{d.group ?? "Deleted group"}</td>{KINDS.map((k) => <td key={k}>{money(sum(rows.filter((r) => r.kind === k)))}</td>)}<td className="font-medium">{money(sum(rows))}</td></tr>;
    })}</Table>}</Card></Page>;
}
