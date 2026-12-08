"use client";
import { useApi } from "@/lib/api";
import { Select } from "./ui";
export function GroupFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { data } = useApi<{ id: number; name: string }[]>("/groups");
  return <Select aria-label="Group" className="max-w-60" value={value} onChange={(e) => onChange(e.target.value)}><option value="">All groups</option>{data?.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</Select>;
}
