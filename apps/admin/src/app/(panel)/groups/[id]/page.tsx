"use client";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Button, Card, Confirm, Field, Input, Loading, Note, Page, Select, Toggle } from "@/components/ui";
import { api, useAction, useApi } from "@/lib/api";
import { useOwner } from "@/lib/me";

type Settings = Record<string, string | number | boolean | number[]>;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WEEK = [0, 1, 2, 3, 4, 5, 6];
type Group = { id: number; name: string; status: string; settings: Settings };
type Person = { id: number; name: string; active: boolean; subscribed: boolean };

export default function GroupPage() {
  const { id } = useParams<{ id: string }>();
  const { data: g, error, reload } = useApi<Group>(`/groups/${id}`);
  const { data: people } = useApi<Person[]>(`/members?groupId=${id}`);
  const { data: mode } = useApi<{ private: boolean }>("/mode");
  const [s, setS] = useState<Settings>({});
  const save = useAction();
  const test = useAction();
  const now = useAction();
  const [tester, setTester] = useState("");
  const owner = useOwner();
  useEffect(() => { if (g) setS(g.settings); }, [g]);
  if (!g || !mode || !("language" in s)) return <Loading error={error} />;
  const solo = mode.private;
  const set = (k: string, v: string | number | boolean | number[]) => setS((old) => ({ ...old, [k]: v }));
  const num = (k: string, label: string, hint?: string, step = 1) => <Field label={label} hint={hint}><Input type="number" step={step} min={0} value={String(s[k])} onChange={(e) => set(k, Number(e.target.value))} /></Field>;
  const flag = (k: string, label: string) => <Toggle label={label} checked={Boolean(s[k])} onChange={(v) => set(k, v)} />;
  const pick = (k: string, label: string, options: [string, string][], hint?: string) => <Field label={label} hint={hint}><Select value={String(s[k])} onChange={(e) => set(k, e.target.value)}>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>;
  const days = Array.isArray(s.recapDays) ? s.recapDays : WEEK;
  const [h, m] = String(s.recapTime).split(":").map(Number);
  const clock = new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const schedule = !days.length ? "No days are chosen, so there's no recap." : `${days.length === 7 ? "Every day" : `Every ${days.map((x) => DAYS[x]).join(", ")}`} at ${clock} (${s.timezone}), covering the ${s.recapHours} hours before then.${Number(s.recapMinMessages) > 0 ? ` Skipped when fewer than ${s.recapMinMessages} messages were sent.` : ""}`;
  const subscribers = people?.filter((p) => p.active && p.subscribed).length ?? 0;
  const dirty = JSON.stringify(s) !== JSON.stringify(g.settings);
  const on = g.status === "active";
  const grid = "grid gap-4 sm:grid-cols-2 lg:grid-cols-3";
  return <Page title={g.name} action={owner && <Button kind={on ? "plain" : "main"} disabled={save.busy} onClick={() => void save.run(() => api(`/groups/${id}`, "PATCH", { status: on ? "paused" : "active" }), on ? "Unlinked" : "Linked").then(reload)}>{on ? "Unlink" : "Link"}</Button>}>
    <p className="text-sm text-soft">{on ? solo ? "Saving messages. Only-me mode is on, so nothing is sent to this group." : "The bot is saving messages and answering here." : "Not linked, so nothing new is saved from this group."}</p>
    <fieldset disabled={!owner} className="space-y-6">
      <Card title="Summaries"><div className={grid}>
        <Field label="Summary language" hint="Or Auto, to follow the chat"><Input list="languages" value={String(s.language)} onChange={(e) => set("language", e.target.value)} /><datalist id="languages">{["Auto", "English", "Nepali", "Hindi"].map((l) => <option key={l} value={l} />)}</datalist></Field>
        {pick("defaultLevel", solo ? "Recap level" : "Level for new members", [["beginner", "Beginner"], ["intermediate", "Intermediate"], ["expert", "Expert"]], solo ? undefined : "Anyone can change their own with /level")}
        {num("blockSize", "Block size", "Messages per cached note, 20 to 200")}
        {!solo && pick("summaryFormat", "Send summaries as", [["text", "Full text"], ["link", "A link to a web page"]], "For summaries people ask for")}
        {!solo && s.summaryFormat === "link" && pick("linkPlace", "Where the link goes", [["dm", "A DM to the person"], ["group", "The group, tagging them"]], "If they ask by DM, it always goes by DM")}
        {!solo && (s.summaryFormat === "link" || s.recapFormat === "link") && num("linkDays", "Links work for (days)", "Anyone with a link can read it, without logging in")}
      </div></Card>
      <Card title="Daily recap" hint={solo ? "A summary of the day, saved in Answers. Nothing is sent on WhatsApp." : "A summary of the day, sent automatically."}>
        {flag("recapEnabled", solo ? "Make it automatically" : "Send it automatically")}
        <p className="mt-1 text-sm text-soft">{s.recapEnabled ? schedule : "It's off."}</p>
        {!solo && Boolean(s.recapEnabled) && s.recapDelivery === "dm" && people && !subscribers && <p className="mt-3 rounded-lg bg-amber-soft px-3 py-2 text-sm text-amber-ink">Nobody has subscribed yet, so nothing will be sent. Members join by sending /subscribe, or you can send it to the group instead.</p>}
        <div className={`mt-4 ${grid}`}>
          <Field label="Time"><Input type="time" value={String(s.recapTime)} onChange={(e) => set("recapTime", e.target.value)} /></Field>
          <Field label="Timezone"><Input list="zones" value={String(s.timezone)} onChange={(e) => set("timezone", e.target.value)} /><datalist id="zones">{["Asia/Kathmandu", ...Intl.supportedValuesOf("timeZone")].map((z) => <option key={z} value={z} />)}</datalist></Field>
          {num("recapHours", "Covers the last (hours)", "24 is one full day. At 3 AM, 27 covers all of the day before")}
          {num("recapMinMessages", "Skip if fewer messages than", "Saves AI on quiet days. 0 never skips")}
          {!solo && pick("recapDelivery", "Send it to", [["dm", "Subscribers, by DM"], ["group", "The group, one post"]], "A group post carries less ban risk")}
          {!solo && pick("recapFormat", "Send it as", [["text", "Full text"], ["link", "A link to a web page"]])}
        </div>
        <div role="group" aria-label="Days" className="mt-4"><p className="mb-1 text-sm font-medium">Days</p><div className="flex flex-wrap gap-2">{WEEK.map((i) => { const on = days.includes(i); return <button key={i} type="button" aria-pressed={on} aria-label={DAYS[i]} onClick={() => set("recapDays", on ? days.filter((x) => x !== i) : [...days, i].sort())} className={`min-h-9 rounded-lg border px-3 text-sm ${on ? "border-accent bg-accent-soft font-medium text-accent" : "border-line text-soft hover:bg-hover"}`}>{DAYS[i]!.slice(0, 3)}</button>; })}</div></div>
        <div className="mt-4"><p className="text-sm font-medium">Include</p><div className="flex flex-wrap gap-x-6">{flag("recapDiscussions", "Discussions")}{flag("recapDecisions", "Decisions")}{flag("recapLearnings", "Learnings")}{flag("recapGlossary", "Glossary")}</div></div>
        <details hidden={solo} className="mt-4"><summary className="text-sm text-soft">Sending speed</summary><div className={`mt-3 ${grid}`}>{num("sendWindowMinutes", "Spread over (minutes)")}{num("minGapSeconds", "Shortest gap (seconds)")}{num("maxGapSeconds", "Longest gap (seconds)")}{num("batchMin", "Smallest batch")}{num("batchMax", "Largest batch")}</div></details>
      </Card>
      <Card title="Media" hint="Each is turned into text by AI so summaries can include it.">
        <div className="flex flex-wrap gap-x-6">{flag("voice", "Voice notes")}{flag("image", "Images")}{flag("video", "Videos")}{flag("document", "Documents")}{flag("link", "Links")}</div>
        <div className={`mt-4 ${grid}`}>{num("maxVoiceSeconds", "Longest voice note (seconds)")}{num("maxVideoSeconds", "Longest video (seconds)")}{num("maxFileMb", "Largest file (MB)")}</div></Card>
      <Card title="Limits"><div className={grid}>{!solo && num("cooldownSeconds", "Wait between requests (seconds)", "Per person")}{num("maxMessages", "Most messages per summary")}{num("dailyBudgetUsd", "Daily AI budget (USD)", "The bot stops using AI when it's reached", 0.1)}{num("monthlyBudgetUsd", "Monthly AI budget (USD)", "The same, for the whole month")}</div></Card>
      {owner && (dirty || save.note) && <div className="sticky bottom-16 z-[5] flex flex-wrap items-center gap-3 rounded-xl border border-line bg-card p-3 shadow-lg md:bottom-4">{dirty && <><Button kind="main" disabled={save.busy} onClick={() => void save.run(() => api(`/groups/${id}`, "PATCH", { settings: s })).then((ok) => { if (ok) void reload(); })}>Save settings</Button><Button disabled={save.busy} onClick={() => setS(g.settings)}>Undo</Button><span className="text-sm text-soft">You have unsaved changes</span></>}{save.note && (!dirty || !save.note.ok) && <Note note={save.note} />}</div>}
    </fieldset>
    {owner && on && solo && <Card title="Make a recap now" hint={dirty ? "Save your changes first." : "It appears in Answers, in about a minute."}><div className="flex flex-wrap items-center gap-3"><Button disabled={dirty || now.busy} onClick={() => void now.run(() => api(`/groups/${id}/send-recap`, "POST"), "Being written")}>Make a recap</Button><Note note={now.note} /></div></Card>}
    {owner && on && !solo && <Card title="Send a recap now" hint={dirty ? "Save your changes first." : "Try it on one person before sending it to everyone."}><div className="flex flex-wrap items-center gap-3">
      <Select aria-label="Person" className="max-w-60" value={tester} onChange={(e) => setTester(e.target.value)}><option value="">Choose a person</option>{people?.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
      <Button disabled={!tester || dirty || test.busy} onClick={() => void test.run(() => api(`/groups/${id}/test-recap`, "POST", { memberId: Number(tester) }), "On its way")}>Send to this person</Button><Note note={test.note} /></div>
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4"><Confirm label={g.settings.recapDelivery === "group" ? "Post it in the group" : `Send to all ${subscribers} subscribers`} sure={g.settings.recapDelivery === "group" ? "Everyone in the group will see it." : `${subscribers} people will get a DM.`} disabled={dirty || now.busy || (g.settings.recapDelivery === "dm" && !subscribers)} onYes={() => void now.run(() => api(`/groups/${id}/send-recap`, "POST"), "On its way")} /><Note note={now.note} /></div></Card>}
  </Page>;
}
