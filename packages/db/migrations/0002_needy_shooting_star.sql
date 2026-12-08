ALTER TABLE "summaries" ALTER COLUMN "start_seq" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "summaries" ALTER COLUMN "end_seq" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "summaries" ADD COLUMN "kind" text DEFAULT 'summary' NOT NULL;--> statement-breakpoint
ALTER TABLE "summaries" ADD COLUMN "term" text;