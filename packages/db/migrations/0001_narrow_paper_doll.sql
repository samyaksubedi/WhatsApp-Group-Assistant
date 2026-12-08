CREATE TABLE "pages" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"token" text NOT NULL,
	"key" text NOT NULL,
	"group_id" integer NOT NULL,
	"member_id" integer,
	"kind" text NOT NULL,
	"markdown" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"message_count" integer NOT NULL,
	"start_seq" integer NOT NULL,
	"end_seq" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pages_token_unique" UNIQUE("token"),
	CONSTRAINT "pages_key_unique" UNIQUE("key")
);
--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pages" ADD CONSTRAINT "pages_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pages_group" ON "pages" USING btree ("group_id","start_seq","end_seq");