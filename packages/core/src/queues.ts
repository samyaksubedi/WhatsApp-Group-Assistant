import { Queue, type ConnectionOptions, type JobsOptions } from "bullmq";
import { splitMessage } from "./text.ts";

export const QUEUES = { enrich: "wa-enrich", tasks: "wa-tasks", outbox: "wa-outbox" } as const;

export type SummariseRange = { kind: "reply"; waId?: string } | { kind: "count"; count: number } | { kind: "hours"; hours: number };
export type EnrichJob = { messageId: number };
/** `to` is the last message to include: the one before the command. */
export type SummariseJob = { type: "summarise"; groupId: number; memberId: number; to: number; range: SummariseRange; /** asked in the group, not by DM */ inGroup?: boolean };
export type ExplainJob = { type: "explain"; groupId: number; memberId: number; term: string };
/** `testMemberId` sends the recap to that person only. `runId` marks an extra one an admin asked for. */
export type RecapJob = { type: "recap"; groupId: number; day: string; testMemberId?: number; runId?: string };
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
    async close() { await Promise.all([enrich.close(), tasks.close(), outbox.close()]); },
  };
}
export type Queues = ReturnType<typeof createQueues>;
