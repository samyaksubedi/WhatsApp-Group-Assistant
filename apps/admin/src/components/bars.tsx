"use client";
import { useState } from "react";

/** One measure over days: single hue, thin bars on a zero baseline, value on hover or focus. */
export function Bars({ title, data, format }: { title: string; data: { day: string; value: number }[]; format: (n: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...data.map((d) => d.value));
  const label = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  const shown = hover === null ? null : data[hover];
  return (
    <figure>
      <figcaption className="flex items-baseline justify-between gap-3"><span className="font-medium">{title}</span>
        <span className="text-sm tabular-nums text-soft" aria-live="polite">{shown ? `${label(shown.day)}: ${format(shown.value)}` : `Peak ${format(max)}`}</span></figcaption>
      <div className="mt-4 flex h-28 items-end border-b border-line" onMouseLeave={() => setHover(null)}>
        {data.map((d, i) => (
          <div key={d.day} tabIndex={0} role="img" aria-label={`${label(d.day)}: ${format(d.value)}`} className="flex h-full flex-1 items-end justify-center" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}>
            <div className={`w-3/5 max-w-5 rounded-t bg-accent ${hover === null || hover === i ? "" : "opacity-40"}`} style={{ height: d.value > 0 ? `max(3px, ${(d.value / max) * 100}%)` : 0 }} />
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-xs text-soft"><span>{label(data[0]!.day)}</span><span>{label(data.at(-1)!.day)}</span></div>
    </figure>
  );
}
