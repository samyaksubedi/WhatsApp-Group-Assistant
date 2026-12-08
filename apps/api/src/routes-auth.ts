import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { adminSessions, adminUsers } from "@wa/db";
import { cookieName, HttpError, type ApiDeps } from "./app.ts";
import { checkLogin, createResetToken, createSession, MIN_PASSWORD, normalEmail, SESSION_DAYS, sha, useResetToken } from "./auth.ts";

const email = z.string().email().max(200);
export const password = z.string().min(MIN_PASSWORD, `Use at least ${MIN_PASSWORD} characters`).max(200);

export async function authRoutes(app: FastifyInstance, d: ApiDeps) {
  const { db, cfg } = d;
  const name = cookieName(cfg);
  const cookieOpts = { path: "/", httpOnly: true, secure: cfg.NODE_ENV === "production", sameSite: "lax" as const };
  const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: "15 minutes" } } });
  /** Counts per account as well as per IP, so spreading guesses over many IPs doesn't help. */
  const perAccount = async (what: string, address: string, max: number) => {
    const key = `acct:${what}:${sha(normalEmail(address))}`;
    const n = await d.redis.incr(key);
    if (n === 1) await d.redis.expire(key, 3600);
    return n <= max;
  };

  app.post("/login", limit(10), async (req, reply) => {
    const body = z.object({ email, password: z.string().min(1).max(200) }).parse(req.body);
    if (!(await perAccount("login", body.email, 20))) throw new HttpError(429, "Too many attempts. Try again in an hour.");
    const user = await checkLogin(db, body.email, body.password);
    if (!user) throw new HttpError(401, "Wrong email or password");
    await d.redis.del(`acct:login:${sha(normalEmail(body.email))}`);
    reply.setCookie(name, await createSession(db, user.id), { ...cookieOpts, maxAge: SESSION_DAYS * 86_400 });
    return { email: user.email, role: user.role };
  });

  app.post("/logout", async (req, reply) => {
    const token = req.cookies[name];
    if (token) await db.delete(adminSessions).where(eq(adminSessions.tokenHash, sha(token)));
    reply.clearCookie(name, cookieOpts);
    return { ok: true };
  });

  app.get("/me", async (req) => {
    if (!req.user) throw new HttpError(401, "Please log in");
    return { email: req.user.email, role: req.user.role };
  });

  app.post("/forgot", limit(5), async (req) => {
    const body = z.object({ email }).parse(req.body);
    // The answer never reveals whether the account exists; the email is sent after answering.
    void (async () => {
      const [user] = await db.select().from(adminUsers).where(eq(adminUsers.email, normalEmail(body.email)));
      if (!user || !d.mail || !(await perAccount("forgot", body.email, 3))) return;
      const token = await createResetToken(db, user.id, 30);
      await d.mail(user.email, "Reset your password", `Open this link to set a new password. It works once, for 30 minutes.\n\n${cfg.APP_URL}/reset#${token}\n\nIf you didn't ask for this, ignore this email.`);
    })().catch((err) => req.log.error({ err }, "reset email failed"));
    return { ok: true };
  });

  app.post("/reset", limit(10), async (req) => {
    const body = z.object({ token: z.string().min(20).max(100), password }).parse(req.body);
    if (!(await useResetToken(db, body.token, body.password))) throw new HttpError(400, "This link has expired or was already used");
    return { ok: true };
  });
}
