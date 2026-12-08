import { UnrecoverableError, Worker } from "bullmq";
import { createLlm, createLogger, createQueues, loadConfig, NoApiKeyError, QUEUES, redisConnection, type EnrichJob, type TaskJob } from "@wa/core";
import { createDb, usage, waitForMigrations } from "@wa/db";
import { jidOf, loadMember, type Deps } from "./deps.ts";
import { enrich, enrichFailed } from "./enrich.ts";
import { recap, tick } from "./recap.ts";
import { explainTerm, summarise } from "./summarise.ts";

const cfg = loadConfig();
const log = createLogger("worker", cfg.LOG_LEVEL);
const db = createDb(cfg.DATABASE_URL);
const queues = createQueues(cfg.REDIS_URL);
const llm = createLlm(cfg, async (u) => { await db.insert(usage).values(u); });
const d: Deps = { db, llm, queues, log, enrichWaitMs: 20_000, appUrl: cfg.APP_URL };

await waitForMigrations(db, (m) => log.info(m));
if (!cfg.OPENAI_API_KEY) log.warn("OPENAI_API_KEY is not set: summaries and media will fail");

const connection = redisConnection(cfg.REDIS_URL);
/** Without a key, retrying can't help. */
const guard = async <T>(fn: () => Promise<T>) => {
  try { return await fn(); } catch (err) { throw err instanceof NoApiKeyError ? new UnrecoverableError(err.message) : err; }
};
const isFinal = (job: { attemptsMade: number; opts: { attempts?: number } }, err: Error) => err instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);

const enrichWorker = new Worker<EnrichJob>(QUEUES.enrich, (job) => guard(() => enrich(d, job.data.messageId)), { connection, concurrency: 3, lockDuration: 120_000 });
enrichWorker.on("failed", (job, err) => {
  if (!job) return;
  log.warn({ message: job.data.messageId, err: err.message }, "enrichment failed");
  if (isFinal(job, err)) void enrichFailed(d, job.data.messageId).catch(() => {});
});

const taskWorker = new Worker<TaskJob>(QUEUES.tasks, (job) => guard(async () => {
  const t = job.data;
  const key = (job.id ?? "").replace(/:/g, "-");
  if (t.type === "tick") return tick(d);
  if (t.type === "summarise") return summarise(d, t, key);
  if (t.type === "explain") return explainTerm(d, t, key);
  return recap(d, t);
}), { connection, concurrency: 3, lockDuration: 180_000 });
taskWorker.on("failed", (job, err) => {
  if (!job) return;
  log.error({ job: job.id, type: job.data.type, err: err.message }, "task failed");
  const t = job.data;
  if ((t.type === "summarise" || t.type === "explain") && t.memberId !== null && isFinal(job, err)) {
    void loadMember(db, t.memberId).then((m) => queues.send(jidOf(m), "Sorry, something went wrong on my side. Please try again in a few minutes.", { key: `sorry-${job.id}` })).catch(() => {});
  }
});
for (const w of [enrichWorker, taskWorker]) w.on("error", (err) => log.error({ err }, "worker error"));

await queues.tasks.upsertJobScheduler("tick", { every: 60_000 }, { name: "tick", data: { type: "tick" }, opts: { attempts: 1, removeOnComplete: true, removeOnFail: { count: 10 } } });
log.info("Worker started");

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(0), 9000).unref();
  await Promise.all([enrichWorker.close(), taskWorker.close()]);
  process.exit(0);
}
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
