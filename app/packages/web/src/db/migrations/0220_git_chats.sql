CREATE TABLE "git_chat_messages" (
	"chat_id" text NOT NULL,
	"seq" integer NOT NULL,
	"role" text NOT NULL,
	"content" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "git_chat_messages_chat_id_seq_pk" PRIMARY KEY("chat_id","seq")
);
--> statement-breakpoint
CREATE TABLE "git_chats" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"ref" text NOT NULL,
	"status" text DEFAULT 'idle' NOT NULL,
	"running_since" timestamp,
	"pending_action" jsonb,
	"sandbox_commit" text,
	"sandbox_started_at" timestamp,
	"sandbox_starts" integer DEFAULT 0 NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_chat_messages" ADD CONSTRAINT "git_chat_messages_chat_id_git_chats_id_fk" FOREIGN KEY ("chat_id") REFERENCES "public"."git_chats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_chats" ADD CONSTRAINT "git_chats_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_chats" ADD CONSTRAINT "git_chats_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "git_chats_user_repository_idx" ON "git_chats" USING btree ("user_id","repository_id","updated_at");--> statement-breakpoint
CREATE INDEX "git_chats_sandbox_idx" ON "git_chats" USING btree ("user_id","sandbox_started_at");