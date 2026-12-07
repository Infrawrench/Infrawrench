ALTER TABLE "git_chat_messages" ADD COLUMN "auto_ran" jsonb;--> statement-breakpoint
ALTER TABLE "git_chats" ADD COLUMN "autonomy" text DEFAULT 'ask' NOT NULL;--> statement-breakpoint
ALTER TABLE "git_chats" ADD COLUMN "autonomy_note" text;