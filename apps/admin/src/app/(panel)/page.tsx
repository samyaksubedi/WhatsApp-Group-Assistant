"use client";
import Link from "next/link";
import { Bars } from "@/components/bars";
import { Badge, Button, Card, Loading, Note, Page } from "@/components/ui";
import { api, money, useAction, useApi, when } from "@/lib/api";
import { useOwner } from "@/lib/me";

type Overview = {
  private: boolean;
  bot: { connection: "open" | "qr" | "connecting" | "closed" | "banned" | "offline"; phone?: string; lastError?: string; since: string }; qr: string | null;
  messagesToday: number; summariesToday: number; costToday: number; costMonth: number; pendingJobs: number; failedJobs: number; days: { day: string; messages: number; cost: number }[];
};
const STATUS = { open: ["green", "Connected"], qr: ["amber", "Waiting for a QR scan"], connecting: ["amber", "Connecting"], closed: ["red", "Disconnected"], banned: ["red", "Refused by WhatsApp"], offline: ["red", "Not running"] } as const;

export default function OverviewPage() {
  const { data: o, error } = useApi<Overview>("/overview", 10_000);
  const { busy, note, run } = useAction();
  const owner = useOwner();
  if (!o) return <Loading error={error} />;
  const [tone, label] = STATUS[o.bot.connection];
  return <Page title="Overview">
    {error && <Note note={{ ok: false, text: error }} />}
    <Card>
      <div className="flex flex-wrap items-center gap-3"><span className="font-medium">WhatsApp</span><Badge tone={tone}>{label}</Badge><Badge>{o.private ? "Only me" : "Answers the group"}</Badge>
        <span className="text-sm text-soft">{o.bot.phone ? `+${o.bot.phone}, ` : ""}since {when(o.bot.since)}</span>
        {owner && ["closed", "banned"].includes(o.bot.connection) && <Button disabled={busy} onClick={() => void run(() => api("/bot/reconnect", "POST"), "Reconnecting, give it a few seconds")}>Reconnect</Button>}
      </div>
      {o.bot.connection !== "open" && o.bot.lastError && <p className="mt-2 text-sm text-soft">{o.bot.lastError}</p>}
      <Note note={note} />
      {o.qr && <div className="mt-5 flex flex-wrap items-center gap-6"><img src={o.qr} alt="QR code to link a WhatsApp account" width={240} height={240} className="rounded-lg border border-line" />
        <ol className="list-decimal space-y-2 pl-5 text-sm"><li>Open WhatsApp on the phone to link</li><li>Settings, Linked devices, Link a device</li><li>Scan this code</li></ol></div>}
      {o.qr && !o.private && <p className="mt-4 rounded-lg bg-amber-soft px-3 py-2 text-sm text-amber-ink">Linking your own number? Turn on <Link href="/settings" className="underline">Only me</Link> first, or the bot will answer people as you.</p>}
    </Card>
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      {([["Messages today", o.messagesToday], ["Answers today", o.summariesToday], ["Cost today", money(o.costToday)], ["Cost this month", money(o.costMonth)]] as const).map(([k, v]) =>
        <div key={k} className="rounded-xl border border-line bg-card p-4 sm:p-5"><p className="text-sm text-soft">{k}</p><p className="mt-1 text-2xl font-semibold">{v}</p></div>)}
    </div>
    <div className="grid gap-4 lg:grid-cols-2">
      <Card><Bars title="Messages, last 14 days" data={o.days.map((d) => ({ day: d.day, value: d.messages }))} format={(n) => n.toLocaleString()} /></Card>
      <Card><Bars title="Cost, last 14 days" data={o.days.map((d) => ({ day: d.day, value: d.cost }))} format={money} /></Card>
    </div>
    <p className="text-sm text-soft"><Link href="/jobs" className="hover:underline">{o.pendingJobs} jobs waiting, {o.failedJobs} failed</Link>. Days are in UTC.</p>
  </Page>;
}
