import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import { z, ZodError } from "zod";
import { readSettings, type Config, type Logger, type Mailer, type Queues } from "@wa/core";
import { auditLog, publicPage, type Db, type Role } from "@wa/db";
import { sql } from "drizzle-orm";
import { sessionUser } from "./auth.ts";
import { adminRoutes } from "./routes-admin.ts";
import { authRoutes } from "./routes-auth.ts";

export type ApiDeps = { cfg: Config; db: Db; queues: Queues; redis: Redis; mail: Mailer | null; log: Logger };
export type User = { id: number; email: string; role: Role };
declare module "fastify" { interface FastifyRequest { user: User | null } }

export class HttpError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) { super(message); this.statusCode = statusCode; }
}

export const cookieName = (cfg: Config) => (cfg.NODE_ENV === "production" ? "__Host-wa_sid" : "wa_sid");

export async function buildApp(d: ApiDeps) {
  const { cfg, db } = d;
  const app = Fastify({ loggerInstance: d.log as never, trustProxy: (_address: string, hop: number) => hop < cfg.TRUST_PROXY_HOPS, bodyLimit: 200_000, disableRequestLogging: true });

  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } } });
  await app.register(cors, { origin: cfg.APP_URL, credentials: true, methods: ["GET", "POST", "PATCH", "DELETE"] });
  await app.register(cookie);
  await app.register(rateLimit, { max: 300, timeWindow: "1 minute", redis: d.redis, nameSpace: "wa-rl-", skipOnError: true });

  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    // Browsers send Origin on every write, so a form on another site can't act as a logged-in admin.
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.headers.origin !== cfg.APP_URL) throw new HttpError(403, "Wrong origin");
    req.user = await sessionUser(db, req.cookies[cookieName(cfg)]);
  });
  app.addHook("onSend", async (_req, reply) => { reply.header("cache-control", "no-store"); });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") });
    const code = err.statusCode ?? 500;
    if (code >= 500) req.log.error({ err, url: req.routeOptions.url }, "request failed");
    return reply.code(code).send({ error: code >= 500 ? "Something went wrong" : err.message });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "Not found" }));

  app.get("/v1/health", async () => ({ status: "ok" }));
  app.get("/v1/health/ready", async (_req, reply) => {
    const check = async (fn: () => Promise<unknown>) => {
      try { await Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 3000).unref())]); return "ok"; } catch { return "fail"; }
    };
    const [database, redis] = await Promise.all([check(() => db.execute(sql`select 1`)), check(() => d.redis.ping())]);
    return reply.code(database === "ok" && redis === "ok" ? 200 : 503).send({ database, redis });
  });

  // Summary pages: no login, the unguessable token is the key.
  app.get("/v1/pages/:token", async (req) => {
    const { token } = z.object({ token: z.string().max(64) }).parse(req.params);
    const page = await publicPage(db, token);
    if (!page) throw new HttpError(404, "This link has expired or was turned off");
    const { timezoneSettings, ...rest } = page;
    const s = readSettings(timezoneSettings);
    return { ...rest, timezone: s.timezone };
  });

  await app.register(async (r) => authRoutes(r, d), { prefix: "/v1/auth" });
  await app.register(async (r) => {
    r.addHook("preHandler", async (req) => {
      if (!req.user) throw new HttpError(401, "Please log in");
      if (req.method !== "GET" && req.user.role !== "owner") throw new HttpError(403, "Viewers can't change things");
    });
    await adminRoutes(r, d);
  }, { prefix: "/v1" });
  return app;
}

export const audit = (d: ApiDeps, req: FastifyRequest, action: string, detail?: unknown) =>
  d.db.insert(auditLog).values({ userEmail: req.user?.email ?? "unknown", action, detail: detail ?? null });
export const idParam = (req: FastifyRequest) => z.object({ id: z.coerce.number().int().positive().max(2 ** 31 - 1) }).parse(req.params).id;
