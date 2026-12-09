"use client";
import { useState } from "react";
import { Button, Confirm, Input, Note } from "@/components/ui";
import { api, useAction, when } from "@/lib/api";
import { useOwner } from "@/lib/me";

export type Shared = { id: number; token: string; expiresAt: string };

/** Makes a public web page of a summary or recap, then shows its link to copy or share. */
export function Share({ answerId, shared: first = null }: { answerId: number; shared?: Shared | null }) {
  const owner = useOwner();
  const [shared, setShared] = useState<Shared | null>(first);
  const [asking, setAsking] = useState(false);
  const [copied, setCopied] = useState(false);
  const { busy, note, run } = useAction();

  if (!shared) {
    if (!owner) return null;
    if (!asking) return <Button onClick={() => setAsking(true)}>Share publicly</Button>;
    return <div className="space-y-2 text-sm">
      <p>Anyone with the link can read this summary without logging in, including the names and messages it quotes.</p>
      <div className="flex gap-2">
        <Button kind="main" disabled={busy} onClick={() => void run(async () => { setShared(await api<Shared>(`/answers/${answerId}/share`, "POST")); }, "Link made").then(() => setAsking(false))}>{busy ? "Making link…" : "Make public link"}</Button>
        <Button disabled={busy} onClick={() => setAsking(false)}>Cancel</Button>
      </div>
      <Note note={note} />
    </div>;
  }

  const url = `${location.origin}/s/${shared.token}`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the link is still there to select */ }
  };
  return <div className="space-y-2">
    <p className="text-sm font-medium">Public link</p>
    <div className="flex flex-wrap gap-2">
      <Input readOnly aria-label="Public link" value={url} className="min-w-0 flex-1 sm:min-w-64" onFocus={(e) => e.target.select()} />
      <Button onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</Button>
      {typeof navigator.share === "function" && <Button onClick={() => void navigator.share({ title: "Chat summary", url }).catch(() => {})}>Share</Button>}
      <a href={url} target="_blank" rel="noreferrer" className="inline-flex min-h-9 items-center rounded-lg border border-line bg-card px-3.5 text-sm font-medium hover:bg-hover">Open</a>
    </div>
    <div className="flex flex-wrap items-center gap-3 text-sm text-soft">
      <span>Works until {when(shared.expiresAt)}.</span>
      {owner && <Confirm label="Stop sharing" sure="The link stops working for good." disabled={busy} onYes={() => void run(() => api(`/pages/${shared.id}`, "DELETE"), "Link turned off").then((ok) => { if (ok) setShared(null); })} />}
    </div>
    <Note note={note} />
  </div>;
}
