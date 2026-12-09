import { z } from "zod";

export const LEVELS = ["beginner", "intermediate", "expert"] as const;
const toggle = (on: boolean) => z.boolean().default(on);

/** Per-group settings, stored as JSON. Missing values get these defaults. */
export const groupSettingsSchema = z.object({
  language: z.string().trim().min(2).max(40).default("English"),
  defaultLevel: z.enum(LEVELS).default("intermediate"),
  blockSize: z.number().int().min(20).max(200).default(50),
  cooldownSeconds: z.number().int().min(0).max(3600).default(120),
  maxMessages: z.number().int().min(50).max(1000).default(400),
  dailyBudgetUsd: z.number().min(0).max(100).default(1),
  monthlyBudgetUsd: z.number().min(0).max(1000).default(20),
  /** "link" sends a short message with a web page instead of the whole text. */
  summaryFormat: z.enum(["text", "link"]).default("text"),
  recapFormat: z.enum(["text", "link"]).default("text"),
  /** Where a requested summary's link goes. Full text always goes by DM. */
  linkPlace: z.enum(["dm", "group"]).default("dm"),
  linkDays: z.number().int().min(1).max(365).default(30),
  voice: toggle(true),
  image: toggle(true),
  video: toggle(false),
  document: toggle(true),
  link: toggle(true),
  maxVoiceSeconds: z.number().int().min(10).max(1800).default(300),
  maxVideoSeconds: z.number().int().min(10).max(900).default(180),
  maxFileMb: z.number().int().min(1).max(50).default(15),
  recapEnabled: toggle(false),
  recapTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("21:00"),
  timezone: z.string().refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "Unknown timezone").default("Asia/Kathmandu"),
  /** 0 is Sunday. */
  recapDays: z.array(z.number().int().min(0).max(6)).max(7).default([0, 1, 2, 3, 4, 5, 6]),
  recapHours: z.number().int().min(1).max(168).default(24),
  /** A scheduled recap is skipped when fewer messages than this were sent in its window. */
  recapMinMessages: z.number().int().min(0).max(1000).default(10),
  recapDelivery: z.enum(["dm", "group"]).default("dm"),
  recapDiscussions: toggle(true),
  recapDecisions: toggle(true),
  recapLearnings: toggle(true),
  recapGlossary: toggle(true),
  sendWindowMinutes: z.number().int().min(5).max(240).default(45),
  minGapSeconds: z.number().int().min(5).max(600).default(20),
  maxGapSeconds: z.number().int().min(5).max(900).default(90),
  batchMin: z.number().int().min(1).max(10).default(1),
  batchMax: z.number().int().min(1).max(10).default(4),
}).refine((s) => s.minGapSeconds <= s.maxGapSeconds, { message: "The minimum gap must not exceed the maximum", path: ["maxGapSeconds"] })
  .refine((s) => s.batchMin <= s.batchMax, { message: "The minimum batch must not exceed the maximum", path: ["batchMax"] });

export type GroupSettings = z.infer<typeof groupSettingsSchema>;

export function readSettings(raw: unknown): GroupSettings {
  const parsed = groupSettingsSchema.safeParse(raw ?? {});
  return parsed.success ? parsed.data : groupSettingsSchema.parse({});
}
