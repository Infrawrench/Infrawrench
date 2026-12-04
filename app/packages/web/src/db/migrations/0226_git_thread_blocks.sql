CREATE TABLE "git_thread_blocks" (
	"id" text PRIMARY KEY NOT NULL,
	"blocked_issue_id" text NOT NULL,
	"blocking_issue_id" text NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_thread_blocks" ADD CONSTRAINT "git_thread_blocks_blocked_issue_id_git_issues_id_fk" FOREIGN KEY ("blocked_issue_id") REFERENCES "public"."git_issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_thread_blocks" ADD CONSTRAINT "git_thread_blocks_blocking_issue_id_git_issues_id_fk" FOREIGN KEY ("blocking_issue_id") REFERENCES "public"."git_issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_thread_blocks" ADD CONSTRAINT "git_thread_blocks_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "git_thread_blocks_pair_idx" ON "git_thread_blocks" USING btree ("blocked_issue_id","blocking_issue_id");--> statement-breakpoint
CREATE INDEX "git_thread_blocks_blocking_idx" ON "git_thread_blocks" USING btree ("blocking_issue_id");