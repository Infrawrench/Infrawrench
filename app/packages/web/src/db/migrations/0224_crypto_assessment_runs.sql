CREATE TABLE "git_crypto_assessment_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"scan_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"trigger" text DEFAULT 'scan' NOT NULL,
	"requested_by_user_id" text,
	"groups_count" integer DEFAULT 0 NOT NULL,
	"assessed_count" integer DEFAULT 0 NOT NULL,
	"groups_left" integer DEFAULT 0 NOT NULL,
	"model" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cost_micros" integer DEFAULT 0 NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_expires_at" timestamp,
	"started_at" timestamp,
	"finished_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_crypto_assessment_runs" ADD CONSTRAINT "git_crypto_assessment_runs_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_crypto_assessment_runs" ADD CONSTRAINT "git_crypto_assessment_runs_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "git_crypto_assessment_runs_repository_idx" ON "git_crypto_assessment_runs" USING btree ("repository_id","created_at");--> statement-breakpoint
CREATE INDEX "git_crypto_assessment_runs_active_idx" ON "git_crypto_assessment_runs" USING btree ("status","created_at") WHERE "git_crypto_assessment_runs"."status" in ('queued', 'running');