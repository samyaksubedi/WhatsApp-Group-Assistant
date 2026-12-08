import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const optional = z.string().optional().transform((v) => v?.trim() || undefined);

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  LOG_LEVEL: z.string().default("info"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  APP_URL: z.string().url().transform((u) => u.replace(/\/+$/, "")),
  PORT: z.coerce.number().default(4000),
  TRUST_PROXY_HOPS: z.coerce.number().default(1),
  OPENAI_API_KEY: optional,
  OPENAI_MODEL: z.string().default("gpt-6-luna"),
  OPENAI_TRANSCRIBE_MODEL: z.string().default("gpt-transcribe"),
  PRICE_INPUT: z.coerce.number().default(0.1),
  PRICE_OUTPUT: z.coerce.number().default(0.5),
  PRICE_AUDIO_MINUTE: z.coerce.number().default(0.0045),
  SMTP_HOST: optional,
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: optional,
  SMTP_PASSWORD: optional,
  MAIL_FROM: optional,
  WA_PROXY_URL: optional,
});
export type Config = z.infer<typeof schema>;

export function loadConfig(): Config {
  const file = fileURLToPath(new URL("../../../.env", import.meta.url));
  if (existsSync(file)) process.loadEnvFile(file); // real environment variables win
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    console.error(`Bad configuration:\n${parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
    process.exit(1);
  }
  return parsed.data;
}
