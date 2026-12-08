import { Redis } from "ioredis";
import { createLogger, createMailer, createQueues, loadConfig, redisConnection } from "@wa/core";
import { createDb, runMigrations } from "@wa/db";
import { buildApp } from "./app.ts";

const cfg = loadConfig();
const log = createLogger("api", cfg.LOG_LEVEL);
await runMigrations(cfg.DATABASE_URL);
log.info("Database is up to date");
const db = createDb(cfg.DATABASE_URL);
const redis = new Redis({ ...redisConnection(cfg.REDIS_URL), maxRetriesPerRequest: 2 });
redis.on("error", (err) => log.error({ err: err.message }, "redis error"));
const app = await buildApp({ cfg, db, redis, log, queues: createQueues(cfg.REDIS_URL), mail: createMailer(cfg) });
await app.listen({ port: cfg.PORT, host: "0.0.0.0" });
log.info(`API on port ${cfg.PORT}, panel expected at ${cfg.APP_URL}`);

for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => {
  setTimeout(() => process.exit(0), 5000).unref();
  void app.close().then(() => process.exit(0));
});
