import type { Llm, Logger, Queues } from "@wa/core";
import { eq } from "drizzle-orm";
import { groups, members, type Db, type Group, type Member } from "@wa/db";

export type Deps = { db: Db; llm: Llm; queues: Queues; log: Logger; /** how long to wait for pending voice notes and images */ enrichWaitMs: number; /** the panel's address, where summary pages live */ appUrl: string };

export async function loadGroup(db: Db, id: number): Promise<Group> {
  const [g] = await db.select().from(groups).where(eq(groups.id, id));
  if (!g) throw new Error(`Group ${id} not found`);
  return g;
}
export async function loadMember(db: Db, id: number): Promise<Member> {
  const [m] = await db.select().from(members).where(eq(members.id, id));
  if (!m) throw new Error(`Member ${id} not found`);
  return m;
}
export const jidOf = (m: Member) => m.pn ?? m.lid!;
export const pageUrl = (d: Deps, token: string) => `${d.appUrl}/s/${token}`;
