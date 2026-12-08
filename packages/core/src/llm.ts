import OpenAI, { toFile } from "openai";
import type { Config } from "./config.ts";

export type UsageKind = "text" | "voice" | "image" | "video" | "link" | "document";
export type UsageEntry = { groupId: number | null; kind: UsageKind; inputTokens: number; outputTokens: number; audioSeconds: number; costUsd: number };
type Meta = { groupId: number | null; kind: UsageKind };

export interface Llm {
  text(o: Meta & { system: string; user: string }): Promise<string>;
  summary(o: Meta & { system: string; user: string }): Promise<{ summary: string; explainedTerms: string[]; teaser: string }>;
  image(o: Meta & { system: string; data: Buffer; mimetype: string }): Promise<string>;
  transcribe(o: Meta & { data: Buffer; fileName: string; seconds: number }): Promise<string>;
}

const SUMMARY_SCHEMA = {
  type: "object", additionalProperties: false, required: ["summary", "explainedTerms", "teaser"],
  properties: { summary: { type: "string" }, explainedTerms: { type: "array", items: { type: "string" } }, teaser: { type: "string" } },
};

export class NoApiKeyError extends Error {
  constructor() { super("OPENAI_API_KEY is not set"); }
}

export function createLlm(cfg: Config, onUsage: (u: UsageEntry) => Promise<void>): Llm {
  // The SDK retries 429s and 5xx with exponential backoff.
  const client = cfg.OPENAI_API_KEY ? new OpenAI({ apiKey: cfg.OPENAI_API_KEY, maxRetries: 4, timeout: 120_000 }) : null;

  async function respond(o: Meta, body: { instructions: string; input: OpenAI.Responses.ResponseInput; schema?: Record<string, unknown> }): Promise<string> {
    if (!client) throw new NoApiKeyError();
    const res = await client.responses.create({
      model: cfg.OPENAI_MODEL,
      instructions: body.instructions,
      input: body.input,
      max_output_tokens: 8000,
      store: false, // don't keep the group's chat in the OpenAI dashboard
      ...(body.schema ? { text: { format: { type: "json_schema" as const, name: "summary", strict: true, schema: body.schema } } } : {}),
    });
    const inputTokens = res.usage?.input_tokens ?? 0;
    const outputTokens = res.usage?.output_tokens ?? 0;
    await onUsage({ groupId: o.groupId, kind: o.kind, inputTokens, outputTokens, audioSeconds: 0, costUsd: (inputTokens * cfg.PRICE_INPUT + outputTokens * cfg.PRICE_OUTPUT) / 1e6 });
    const text = res.output_text?.trim();
    if (!text) throw new Error(`The model returned no text (${res.status ?? "unknown"})`);
    return text;
  }

  return {
    text: (o) => respond(o, { instructions: o.system, input: [{ role: "user", content: o.user }] }),
    async summary(o) {
      const raw = await respond(o, { instructions: o.system, input: [{ role: "user", content: o.user }], schema: SUMMARY_SCHEMA });
      return JSON.parse(raw) as { summary: string; explainedTerms: string[]; teaser: string };
    },
    image: (o) => respond(o, {
      instructions: o.system,
      input: [{ role: "user", content: [{ type: "input_image", detail: "auto", image_url: `data:${o.mimetype};base64,${o.data.toString("base64")}` }] }],
    }),
    async transcribe(o) {
      if (!client) throw new NoApiKeyError();
      const res = await client.audio.transcriptions.create({ model: cfg.OPENAI_TRANSCRIBE_MODEL, file: await toFile(o.data, o.fileName) });
      await onUsage({ groupId: o.groupId, kind: o.kind, inputTokens: 0, outputTokens: 0, audioSeconds: Math.round(o.seconds), costUsd: (o.seconds / 60) * cfg.PRICE_AUDIO_MINUTE });
      return res.text.trim();
    },
  };
}
