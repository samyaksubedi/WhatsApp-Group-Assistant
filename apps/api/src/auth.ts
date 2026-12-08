import { createHash, randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";
import { and, eq, gt, isNull } from "drizzle-orm";
import { adminSessions, adminUsers, passwordResets, type Db } from "@wa/db";

export const SESSION_DAYS = 7;
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
export const MIN_PASSWORD = 12;
export const normalEmail = (e: string) => e.trim().toLowerCase();

export const hashPassword = (p: string) => hash(p);
// Checked when the account doesn't exist, so a wrong email takes as long as a wrong password.
const dummy = hash(randomBytes(16).toString("hex"));

export async function checkLogin(db: Db, email: string, password: string) {
  const [user] = await db.select().from(adminUsers).where(eq(adminUsers.email, normalEmail(email)));
  const ok = await verify(user?.passwordHash ?? (await dummy), password);
  return user?.passwordHash && ok ? user : null;
}

export async function createSession(db: Db, userId: number): Promise<string> {
  const token = newToken();
  await db.insert(adminSessions).values({ tokenHash: sha(token), userId, expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000) });
  return token;
}

export async function sessionUser(db: Db, token: string | undefined) {
  if (!token) return null;
  const [row] = await db.select({ id: adminUsers.id, email: adminUsers.email, role: adminUsers.role }).from(adminSessions)
    .innerJoin(adminUsers, eq(adminUsers.id, adminSessions.userId))
    .where(and(eq(adminSessions.tokenHash, sha(token)), gt(adminSessions.expiresAt, new Date())));
  return row ?? null;
}

export async function createResetToken(db: Db, userId: number, minutes: number): Promise<string> {
  const token = newToken();
  await db.delete(passwordResets).where(eq(passwordResets.userId, userId)); // an older link stops working
  await db.insert(passwordResets).values({ tokenHash: sha(token), userId, expiresAt: new Date(Date.now() + minutes * 60_000) });
  return token;
}

export async function setPassword(db: Db, userId: number, password: string) {
  const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    await tx.update(adminUsers).set({ passwordHash }).where(eq(adminUsers.id, userId));
    await tx.delete(adminSessions).where(eq(adminSessions.userId, userId)); // signed out everywhere
  });
}

/** Uses a reset link. The update is atomic, so a link works once. */
export async function useResetToken(db: Db, token: string, password: string): Promise<boolean> {
  const [row] = await db.update(passwordResets).set({ usedAt: new Date() })
    .where(and(eq(passwordResets.tokenHash, sha(token)), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date()))).returning();
  if (!row) return false;
  await setPassword(db, row.userId, password);
  return true;
}
