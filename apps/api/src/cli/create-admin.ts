// Creates an owner: node apps/api/src/cli/create-admin.ts --email you@example.com
import { loadConfig } from "@wa/core";
import { adminUsers, createDb, runMigrations } from "@wa/db";
import { hashPassword, MIN_PASSWORD } from "../auth.ts";
import { askPassword, emailArg } from "./ask.ts";

try {
  const email = emailArg();
  const cfg = loadConfig();
  await runMigrations(cfg.DATABASE_URL);
  const db = createDb(cfg.DATABASE_URL);
  const passwordHash = await hashPassword(await askPassword(MIN_PASSWORD));
  const [row] = await db.insert(adminUsers).values({ email, passwordHash, role: "owner" }).onConflictDoNothing().returning();
  console.log(row ? `Created ${email}. Log in at ${cfg.APP_URL}` : `${email} already exists. Use reset-admin-password.ts to change the password.`);
  process.exit(row ? 0 : 1);
} catch (err) { console.error((err as Error).message); process.exit(1); }
