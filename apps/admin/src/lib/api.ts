"use client";
import { useCallback, useEffect, useRef, useState } from "react";

const BASE = `${process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100"}/v1`;

export async function api<T = unknown>(path: string, method: "GET" | "POST" | "PATCH" | "DELETE" = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, { method, credentials: "include", ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
  } catch { throw new Error("Can't reach the server"); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("/auth/login")) { location.href = "/login"; }
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Something went wrong");
  return data as T;
}

/** Loads a path, again whenever it changes, and every `refreshMs` if given. */
export function useApi<T>(path: string, refreshMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const id = ++latest.current;
    try {
      const d = await api<T>(path);
      if (id === latest.current) { setData(d); setError(""); }
    } catch (e) { if (id === latest.current) setError((e as Error).message); }
  }, [path]);
  useEffect(() => {
    void reload();
    const t = refreshMs ? setInterval(() => void reload(), refreshMs) : undefined;
    return () => clearInterval(t);
  }, [reload, refreshMs]);
  return { data, error, reload };
}

/** Runs an action with busy and message state for its button. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (fn: () => Promise<unknown>, done = "Saved") => {
    setBusy(true); setNote(null);
    try { await fn(); setNote({ ok: true, text: done }); return true; } catch (e) { setNote({ ok: false, text: (e as Error).message }); return false; } finally { setBusy(false); }
  };
  return { busy, note, run };
}

export const money = (n: number) => `$${n.toFixed(n !== 0 && n < 0.1 ? 4 : 2)}`;
export const when = (d: string | number) => new Date(d).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
