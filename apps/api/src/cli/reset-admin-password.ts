// Sets a new password, even when email is down: node apps/api/src/cli/reset-admin-password.ts --email you@example.com
import { eq } from "drizzle-orm";
import { loadConfig } from "@wa/core";
import { adminUsers, createDb } from "@wa/db";
import { MIN_PASSWORD, setPassword } from "../auth.ts";
import { askPassword, emailArg } from "./ask.ts";

try {
  const email = emailArg();
  const db = createDb(loadConfig().DATABASE_URL);
  const [user] = await db.select().from(adminUsers).where(eq(adminUsers.email, email));
  if (!user) throw new Error(`There's no admin called ${email}`);
  await setPassword(db, user.id, await askPassword(MIN_PASSWORD));
  console.log("Password changed, and signed out everywhere.");
  process.exit(0);
} catch (err) { console.error((err as Error).message); process.exit(1); }
