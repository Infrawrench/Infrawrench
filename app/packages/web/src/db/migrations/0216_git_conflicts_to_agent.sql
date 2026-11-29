ALTER TABLE "git_pull_requests" ADD COLUMN "conflict_sent_head_oid" text;--> statement-breakpoint
ALTER TABLE "git_pull_requests" ADD COLUMN "conflict_sent_base_oid" text;--> statement-breakpoint
ALTER TABLE "git_review_settings" ADD COLUMN "conflicts_to_agent" boolean DEFAULT true NOT NULL;