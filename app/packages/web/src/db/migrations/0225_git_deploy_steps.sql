CREATE TABLE "git_deploy_steps" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"pull_request_id" text NOT NULL,
	"body" text NOT NULL,
	"author_user_id" text,
	"agent" jsonb,
	"done_by_user_id" text,
	"done_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_deploy_steps" ADD CONSTRAINT "git_deploy_steps_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_deploy_steps" ADD CONSTRAINT "git_deploy_steps_pull_request_id_git_pull_requests_issue_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."git_pull_requests"("issue_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_deploy_steps" ADD CONSTRAINT "git_deploy_steps_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_deploy_steps" ADD CONSTRAINT "git_deploy_steps_done_by_user_id_users_id_fk" FOREIGN KEY ("done_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "git_deploy_steps_pull_idx" ON "git_deploy_steps" USING btree ("pull_request_id","created_at");