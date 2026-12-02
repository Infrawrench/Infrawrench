CREATE TABLE "git_github_accounts" (
	"user_id" text PRIMARY KEY NOT NULL,
	"github_user_id" bigint,
	"login" text,
	"credentials_ciphertext" text,
	"credentials_iv" text,
	"token_expires_at" timestamp,
	"oauth_state" text,
	"oauth_state_expires_at" timestamp,
	"return_to" text,
	"connected_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_github_comment_links" (
	"link_id" text NOT NULL,
	"github_comment_id" bigint NOT NULL,
	"comment_id" text,
	"github_number" integer NOT NULL,
	"synced_digest" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "git_github_comment_links_link_id_github_comment_id_pk" PRIMARY KEY("link_id","github_comment_id")
);
--> statement-breakpoint
CREATE TABLE "git_github_issue_links" (
	"link_id" text NOT NULL,
	"github_number" integer NOT NULL,
	"issue_id" text,
	"is_pull_request" boolean DEFAULT false NOT NULL,
	"synced_digest" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "git_github_issue_links_link_id_github_number_pk" PRIMARY KEY("link_id","github_number")
);
--> statement-breakpoint
CREATE TABLE "git_github_links" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"installation_id" bigint NOT NULL,
	"github_repo_id" bigint NOT NULL,
	"github_owner" text NOT NULL,
	"github_name" text NOT NULL,
	"sync_code" boolean DEFAULT true NOT NULL,
	"sync_issues" boolean DEFAULT true NOT NULL,
	"sync_pull_requests" boolean DEFAULT true NOT NULL,
	"sync_statuses" boolean DEFAULT true NOT NULL,
	"github_may_update_protected" boolean DEFAULT false NOT NULL,
	"exclude" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"synced_refs" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cursors" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"linked_at" timestamp DEFAULT now() NOT NULL,
	"pending_generation" bigint DEFAULT 1 NOT NULL,
	"synced_generation" bigint DEFAULT 0 NOT NULL,
	"lease_token" text,
	"lease_until" timestamp,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp DEFAULT now() NOT NULL,
	"last_status" text,
	"last_error" text,
	"last_result" jsonb,
	"last_attempt_at" timestamp,
	"last_synced_at" timestamp,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_commit_statuses" ADD COLUMN "source" text;--> statement-breakpoint
ALTER TABLE "git_github_accounts" ADD CONSTRAINT "git_github_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_github_comment_links" ADD CONSTRAINT "git_github_comment_links_link_id_git_github_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."git_github_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_github_comment_links" ADD CONSTRAINT "git_github_comment_links_comment_id_git_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."git_comments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_github_issue_links" ADD CONSTRAINT "git_github_issue_links_link_id_git_github_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."git_github_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_github_issue_links" ADD CONSTRAINT "git_github_issue_links_issue_id_git_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."git_issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_github_links" ADD CONSTRAINT "git_github_links_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_github_links" ADD CONSTRAINT "git_github_links_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "git_github_accounts_github_user_idx" ON "git_github_accounts" USING btree ("github_user_id") WHERE "git_github_accounts"."github_user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "git_github_accounts_state_idx" ON "git_github_accounts" USING btree ("oauth_state") WHERE "git_github_accounts"."oauth_state" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "git_github_comment_links_comment_idx" ON "git_github_comment_links" USING btree ("comment_id") WHERE "git_github_comment_links"."comment_id" is not null;--> statement-breakpoint
CREATE INDEX "git_github_comment_links_deleted_idx" ON "git_github_comment_links" USING btree ("link_id") WHERE "git_github_comment_links"."comment_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "git_github_issue_links_issue_idx" ON "git_github_issue_links" USING btree ("issue_id") WHERE "git_github_issue_links"."issue_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "git_github_links_repository_idx" ON "git_github_links" USING btree ("repository_id");--> statement-breakpoint
CREATE UNIQUE INDEX "git_github_links_github_repo_idx" ON "git_github_links" USING btree ("github_repo_id");--> statement-breakpoint
CREATE INDEX "git_github_links_installation_idx" ON "git_github_links" USING btree ("installation_id");--> statement-breakpoint
CREATE INDEX "git_github_links_due_idx" ON "git_github_links" USING btree ("enabled","next_attempt_at");