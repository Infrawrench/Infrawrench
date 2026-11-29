CREATE TABLE "git_secret_ci_lends" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"pattern" text NOT NULL,
	"added_by_user_id" text,
	"added_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_secret_ci_lends" ADD CONSTRAINT "git_secret_ci_lends_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_secret_ci_lends" ADD CONSTRAINT "git_secret_ci_lends_added_by_user_id_users_id_fk" FOREIGN KEY ("added_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "git_secret_ci_lends_repo_pattern_idx" ON "git_secret_ci_lends" USING btree ("repository_id","pattern");