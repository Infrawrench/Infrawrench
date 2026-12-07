CREATE TABLE "git_notification_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"email_enabled" boolean DEFAULT true NOT NULL,
	"disabled_kinds" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"repository_id" text NOT NULL,
	"issue_id" text NOT NULL,
	"kind" text NOT NULL,
	"action" text NOT NULL,
	"actor_user_id" text,
	"excerpt" text DEFAULT '' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"sent_at" timestamp,
	"attempts" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_notification_settings" ADD CONSTRAINT "git_notification_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_notifications" ADD CONSTRAINT "git_notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_notifications" ADD CONSTRAINT "git_notifications_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_notifications" ADD CONSTRAINT "git_notifications_issue_id_git_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."git_issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_notifications" ADD CONSTRAINT "git_notifications_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "git_notifications_owed_idx" ON "git_notifications" USING btree ("created_at") WHERE "git_notifications"."sent_at" IS NULL;--> statement-breakpoint
CREATE INDEX "git_notifications_created_idx" ON "git_notifications" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "git_notifications_user_idx" ON "git_notifications" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "git_notifications_issue_idx" ON "git_notifications" USING btree ("issue_id");