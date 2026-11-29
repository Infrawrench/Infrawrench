ALTER TABLE "git_pull_requests" ADD COLUMN "ci_failure_sent_head_oid" text;--> statement-breakpoint
ALTER TABLE "git_review_settings" ADD COLUMN "ci_failures_to_agent" boolean DEFAULT true NOT NULL;