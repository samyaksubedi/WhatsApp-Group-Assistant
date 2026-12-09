import { Queue, type ConnectionOptions, type JobsOptions } from "bullmq";
import type { LEVELS } from "./settings.ts";
import { splitMessage } from "./text.ts";

export const QUEUES = { enrich: "wa-enrich", tasks: "wa-tasks", outbox: "wa-outbox" } as const;

export type SummariseRange = { kind: "reply"; waId?: string } | { kind: "count"; count: number } | { kind: "hours"; hours: number };
/** Who asked: a member, answered on WhatsApp, or (null) an admin, answered only in the panel. */
type Asker = { memberId: number } | { memberId: null; level: (typeof LEVELS)[number]; length: "short" | "normal" | "detailed" };
export type EnrichJob = { messageId: number };
/** `to` is the last message to include: the one before the command. */
export type SummariseJob = Asker & { type: "summarise"; groupId: number; to: number; range: SummariseRange; /** asked in the group, not by DM */ inGroup?: boolean };
export type ExplainJob = Asker & { type: "explain"; groupId: number; term: string };
/** What an admin sees when a question asked in the panel is done: a saved answer, or a reason there isn't one. */
export type AskResult = { answerId: number } | { message: string };
/** `testMemberId` sends the recap to that person only. `runId` marks an extra one an admin asked for. */
/** `until` is when the recap was due (ISO); it covers the hours before it. Without it, the hours before now. */
export type RecapJob = { type: "recap"; groupId: number; day: string; until?: string; testMemberId?: number; runId?: string };
export type TaskJob = SummariseJob | ExplainJob | RecapJob | { type: "tick" };
export type OutboxJob = { jid: string; text: string; mentions?: string[] };

export function redisConnection(url: string) {
  const u = new URL(url);
  return {
    host: u.hostname, port: Number(u.port || 6379), db: Number(u.pathname.slice(1) || 0),
    ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
    ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    ...(u.protocol === "rediss:" ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
  } satisfies ConnectionOptions;
}

const defaults: JobsOptions = { attempts: 3, backoff: { type: "exponential", delay: 10_000 }, removeOnComplete: { count: 200, age: 86_400 }, removeOnFail: { count: 500, age: 14 * 86_400 } };

export function createQueues(url: string, prefix = "bull") {
  const opts = { connection: redisConnection(url), prefix, defaultJobOptions: defaults };
  const enrich = new Queue<EnrichJob>(QUEUES.enrich, opts);
  const tasks = new Queue<TaskJob>(QUEUES.tasks, opts);
  const outbox = new Queue<OutboxJob>(QUEUES.outbox, opts);
  return {
    enrich, tasks, outbox,
    /** Queues a WhatsApp message for the bot to send, split if it's long. `key` makes a repeat a no-op. */
    async send(jid: string, text: string, o: { key?: string; delay?: number; mentions?: string[] } = {}) {
      for (const [i, part] of splitMessage(text).entries()) {
        await outbox.add("send", { jid, text: part, ...(o.mentions ? { mentions: o.mentions } : {}) }, { ...(o.key ? { jobId: `${o.key}-${i}` } : {}), delay: o.delay ? o.delay + i * 3000 : 0 });
      }
    },
    /** Drops messages not sent yet. */
    clearOutbox: () => outbox.drain(true),
    /** Removes every job, and the chat text in them, except the worker's clock. */
    async clear() {
      await Promise.all([enrich.drain(true), outbox.drain(true)]);
      for (const j of await tasks.getJobs(["waiting", "delayed", "prioritized"])) if (j && j.name !== "tick") await j.remove().catch(() => {});
      for (const q of [enrich, tasks, outbox]) for (const state of ["completed", "failed"] as const) await q.clean(0, 0, state);
    },
    async close() { await Promise.all([enrich.close(), tasks.close(), outbox.close()]); },
  };
}
export type Queues = ReturnType<typeof createQueues>;
