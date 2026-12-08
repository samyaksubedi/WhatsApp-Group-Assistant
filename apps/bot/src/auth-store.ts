import { and, eq, inArray, sql } from "drizzle-orm";
import { BufferJSON, initAuthCreds, proto, type AuthenticationCreds, type AuthenticationState, type SignalDataSet, type SignalDataTypeMap } from "baileys";
import { waAuth, type Db } from "@wa/db";

const encode = (v: unknown) => JSON.stringify(v, BufferJSON.replacer);
const decode = (s: string) => JSON.parse(s, BufferJSON.reviver);

/** Keeps the WhatsApp session in Postgres, so it survives deploys and is in every database backup. */
export async function postgresAuth(db: Db): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }> {
  const [row] = await db.select().from(waAuth).where(and(eq(waAuth.type, "creds"), eq(waAuth.id, "creds")));
  const creds: AuthenticationCreds = row ? decode(row.value) : initAuthCreds();
  const upsert = (rows: (typeof waAuth.$inferInsert)[]) => db.insert(waAuth).values(rows).onConflictDoUpdate({ target: [waAuth.type, waAuth.id], set: { value: sql`excluded.value` } });
  return {
    state: {
      creds,
      keys: {
        async get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
          const out: { [id: string]: SignalDataTypeMap[T] } = {};
          if (!ids.length) return out;
          const rows = await db.select().from(waAuth).where(and(eq(waAuth.type, type), inArray(waAuth.id, ids)));
          for (const r of rows) {
            const value = decode(r.value);
            out[r.id] = type === "app-state-sync-key" ? proto.Message.AppStateSyncKeyData.fromObject(value) : value;
          }
          return out;
        },
        async set(data: SignalDataSet) {
          await db.transaction(async (tx) => {
            for (const [type, entries] of Object.entries(data)) {
              const pairs = Object.entries(entries ?? {});
              const remove = pairs.filter(([, v]) => v == null).map(([id]) => id);
              const put = pairs.filter(([, v]) => v != null).map(([id, v]) => ({ type, id, value: encode(v) }));
              if (remove.length) await tx.delete(waAuth).where(and(eq(waAuth.type, type), inArray(waAuth.id, remove)));
              // Pre-keys arrive in batches of hundreds; stay well under Postgres' parameter limit.
              for (let i = 0; i < put.length; i += 500) {
                await tx.insert(waAuth).values(put.slice(i, i + 500)).onConflictDoUpdate({ target: [waAuth.type, waAuth.id], set: { value: sql`excluded.value` } });
              }
            }
          });
        },
      },
    },
    saveCreds: async () => { await upsert([{ type: "creds", id: "creds", value: encode(creds) }]); },
  };
}

export const clearAuth = (db: Db) => db.delete(waAuth);
