"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Loading } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { MeContext, type Me } from "@/lib/me";

// The first four are the phone's tabs; the rest are under More.
const NAV = [
  ["/", "Overview", "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"],
  ["/ask", "Summarise", "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 16v5M16.5 18.5h5"],
  ["/messages", "Messages", "M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5z"],
  ["/answers", "Answers", "M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h5"],
  ["/groups", "Groups", "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a7 7 0 0 1 14 0v1M16 3.5a4 4 0 0 1 0 7M18.5 14.5a6 6 0 0 1 3.5 5.5v1"],
  ["/members", "Members", "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0"],
  ["/jobs", "Jobs", "M4 6h16M4 12h16M4 18h10"],
  ["/costs", "Costs", "M12 3v18M16.5 8c0-1.5-2-2.5-4.5-2.5S7.5 6.5 7.5 8.5c0 4.5 9.5 2.5 9.5 7 0 2-2 3-5 3s-5-1-5-2.5"],
  ["/settings", "Settings", "M4 7h9M19 7h1M4 17h1M11 17h9M16 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8 20a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"],
] as const;
type Item = (typeof NAV)[number];
const Icon = ({ d }: { d: string }) => <svg aria-hidden viewBox="0 0 24 24" className="size-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;

export default function Panel({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { data: me, error } = useApi<Me>("/auth/me");
  const [more, setMore] = useState(false);
  useEffect(() => setMore(false), [path]);
  if (!me) return <Loading error={error} />;
  const isOn = (href: string) => href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`);
  const logout = () => void api("/auth/logout", "POST").finally(() => { location.href = "/login"; });
  const row = ([href, label, icon]: Item) => <Link key={href} href={href} aria-current={isOn(href) ? "page" : undefined} className={`flex min-h-10 items-center gap-3 rounded-lg px-3 text-sm ${isOn(href) ? "bg-accent-soft font-medium text-accent" : "text-soft hover:bg-hover"}`}><Icon d={icon} />{label}</Link>;
  const tab = (on: boolean) => `flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs ${on ? "font-medium text-accent" : "text-soft"}`;
  const rest = NAV.slice(4);
  return <MeContext.Provider value={me}>
    <div className="min-h-dvh md:flex">
      <nav aria-label="Main" className="sticky top-0 hidden h-dvh w-56 shrink-0 flex-col border-r border-line bg-card p-4 md:flex">
        <p className="px-3 pb-5 pt-2 font-semibold">WhatsApp Assistant</p>
        <div className="space-y-1">{NAV.map(row)}</div>
        <div className="mt-auto px-3 text-xs text-soft"><p className="truncate">{me.email}</p><button className="py-1 hover:underline" onClick={logout}>Log out</button></div>
      </nav>
      <main className="min-w-0 flex-1">{children}</main>
      {more && <button aria-label="Close menu" className="fixed inset-0 z-10 bg-black/30 md:hidden" onClick={() => setMore(false)} />}
      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-card pb-[env(safe-area-inset-bottom)] md:hidden">
        {more && <div className="space-y-1 border-b border-line p-3">{rest.map(row)}<div className="flex items-center justify-between gap-3 px-3 pt-2 text-sm text-soft"><span className="truncate">{me.email}</span><button className="min-h-10 shrink-0" onClick={logout}>Log out</button></div></div>}
        <div className="flex">
          {NAV.slice(0, 4).map(([href, label, icon]) => <Link key={href} href={href} onClick={() => setMore(false)} aria-current={isOn(href) ? "page" : undefined} className={tab(isOn(href))}><Icon d={icon} />{label}</Link>)}
          <button aria-expanded={more} className={tab(more || rest.some((n) => isOn(n[0])))} onClick={() => setMore(!more)}><Icon d="M5 12h.01M12 12h.01M19 12h.01" />More</button>
        </div>
      </nav>
    </div>
  </MeContext.Provider>;
}
