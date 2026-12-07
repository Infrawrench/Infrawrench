CREATE TABLE "git_chat_events" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"pull_request_id" text NOT NULL,
	"kind" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"delivered_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "git_chat_pages" (
	"chat_id" text NOT NULL,
	"pull_request_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "git_chat_pages_chat_id_pull_request_id_pk" PRIMARY KEY("chat_id","pull_request_id")
);
--> statement-breakpoint
ALTER TABLE "git_chat_messages" ADD COLUMN "forge_events" jsonb;--> statement-breakpoint
ALTER TABLE "git_chats" ADD COLUMN "wake_at" timestamp;--> statement-breakpoint
ALTER TABLE "git_chats" ADD COLUMN "model" text;--> statement-breakpoint
ALTER TABLE "git_chats" ADD COLUMN "effort" text;--> statement-breakpoint
ALTER TABLE "git_chat_events" ADD CONSTRAINT "git_chat_events_chat_id_git_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."git_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_chat_events" ADD CONSTRAINT "git_chat_events_pull_request_id_git_pull_requests_issue_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."git_pull_requests"("issue_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_chat_pages" ADD CONSTRAINT "git_chat_pages_chat_id_git_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."git_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_chat_pages" ADD CONSTRAINT "git_chat_pages_pull_request_id_git_pull_requests_issue_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."git_pull_requests"("issue_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "git_chat_events_once_idx" ON "git_chat_events" USING btree ("chat_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "git_chat_events_waiting_idx" ON "git_chat_events" USING btree ("chat_id","delivered_at");--> statement-breakpoint
CREATE INDEX "git_chat_pages_pull_request_idx" ON "git_chat_pages" USING btree ("pull_request_id");--> statement-breakpoint
CREATE INDEX "git_chats_wake_idx" ON "git_chats" USING btree ("wake_at");