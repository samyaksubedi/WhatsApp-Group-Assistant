"use client";
import { useState, type ComponentProps, type ReactNode } from "react";

export const Page = ({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) => (
  <div className="mx-auto max-w-5xl px-4 pb-28 pt-6 sm:px-8 md:py-8">
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-semibold">{title}</h1>{action}</div>
    <div className="space-y-6">{children}</div>
  </div>
);
export const Card = ({ title, hint, children }: { title?: string; hint?: string; children: ReactNode }) => (
  <section className="rounded-xl border border-line bg-card p-5">
    {title && <h2 className="font-medium">{title}</h2>}
    {hint && <p className="mt-1 text-sm text-soft">{hint}</p>}
    <div className={title ? "mt-4" : ""}>{children}</div>
  </section>
);
export const Button = ({ kind = "plain", className = "", ...p }: ComponentProps<"button"> & { kind?: "plain" | "main" | "danger" }) => (
  <button type="button" {...p} className={`min-h-9 rounded-lg px-3.5 py-1.5 text-sm font-medium disabled:cursor-default disabled:opacity-50 ${kind === "main" ? "bg-accent text-on-accent hover:opacity-90" : kind === "danger" ? "border border-red-line text-red-ink hover:bg-red-soft" : "border border-line bg-card hover:bg-hover"} ${className}`} />
);
export const inputClass = "min-h-9 w-full rounded-lg border border-line bg-card px-3 py-1.5 text-sm";
export const Input = (p: ComponentProps<"input">) => <input {...p} className={`${inputClass} ${p.className ?? ""}`} />;
export const Select = (p: ComponentProps<"select">) => <select {...p} className={`${inputClass} ${p.className ?? ""}`} />;
export const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
  <label className="block"><span className="mb-1 block text-sm font-medium">{label}</span>{children}{hint && <span className="mt-1 block text-xs text-soft">{hint}</span>}</label>
);
export const Toggle = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) => (
  <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-sm"><input type="checkbox" className="size-4 accent-accent" checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>
);
const TONES = { green: "bg-green-soft text-green-ink", amber: "bg-amber-soft text-amber-ink", red: "bg-red-soft text-red-ink", gray: "bg-hover text-soft" };
export const Badge = ({ tone = "gray", children }: { tone?: keyof typeof TONES; children: ReactNode }) => <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${TONES[tone]}`}>{children}</span>;
export const Note = ({ note }: { note: { ok: boolean; text: string } | null }) => note && <p role="status" className={`text-sm ${note.ok ? "text-green-ink" : "text-red-ink"}`}>{note.text}</p>;
export const Empty = ({ children }: { children: ReactNode }) => <p className="py-6 text-center text-sm text-soft">{children}</p>;
export const Loading = ({ error }: { error?: string }) => <p className={`py-10 text-center text-sm ${error ? "text-red-ink" : "text-soft"}`}>{error || "Loading…"}</p>;
export const Table = ({ head, children }: { head: string[]; children: ReactNode }) => (
  <div className="-mx-5 overflow-x-auto px-5"><table className="w-full text-left text-sm"><thead><tr>{head.map((h) => <th key={h} className="whitespace-nowrap border-b border-line pb-2 pr-4 font-medium text-soft">{h}</th>)}</tr></thead>
    <tbody className="[&_td]:border-b [&_td]:border-line [&_td]:py-2.5 [&_td]:pr-4 [&_tr:last-child_td]:border-0">{children}</tbody></table></div>
);
/** Asks again in place, for things that can't be undone. */
export function Confirm({ label, sure, onYes, disabled }: { label: string; sure: string; onYes: () => void; disabled?: boolean }) {
  const [ask, setAsk] = useState(false);
  if (!ask) return <Button kind="danger" disabled={disabled} onClick={() => setAsk(true)}>{label}</Button>;
  return <span className="inline-flex flex-wrap items-center gap-2 text-sm">{sure}<Button kind="danger" onClick={() => { setAsk(false); onYes(); }}>Yes</Button><Button onClick={() => setAsk(false)}>No</Button></span>;
}
/** A row of choices where one is on. Scrolls sideways on a phone. */
export function Chips<T extends string>({ label, options, value, onChange }: { label: string; options: { value: T; label: string; count?: number }[]; value: T; onChange: (v: T) => void }) {
  return <div role="group" aria-label={label} className="-mx-4 flex gap-2 overflow-x-auto px-4 py-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">{options.map((o) => {
    const on = o.value === value;
    return <button key={o.value} type="button" aria-pressed={on} onClick={() => onChange(o.value)} className={`min-h-9 shrink-0 rounded-full border px-3.5 text-sm ${on ? "border-accent bg-accent-soft font-medium text-accent" : "border-line bg-card hover:bg-hover"}`}>{o.label}{o.count !== undefined && <span className={`ml-1.5 tabular-nums ${on ? "" : "text-soft"}`}>{o.count}</span>}</button>;
  })}</div>;
}
export const AuthBox = ({ title, children }: { title: string; children: ReactNode }) => (
  <main className="grid min-h-dvh place-items-center px-4"><div className="w-full max-w-sm rounded-xl border border-line bg-card p-7"><p className="text-sm text-soft">WhatsApp Assistant</p><h1 className="mb-5 mt-1 text-lg font-semibold">{title}</h1>{children}</div></main>
);
