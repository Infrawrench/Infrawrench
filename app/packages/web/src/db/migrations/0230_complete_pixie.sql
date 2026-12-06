CREATE TABLE "git_agent_machine_settings" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"account_id" text,
	"model" text,
	"max_machines" integer DEFAULT 3 NOT NULL,
	"max_cost_cents" integer,
	"host_setup" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_agent_machines" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"repository_id" text,
	"pull_request_id" text,
	"account_id" text NOT NULL,
	"plugin_id" text NOT NULL,
	"host_label" text NOT NULL,
	"model" text,
	"state" text NOT NULL,
	"outcome" text,
	"reason" text,
	"handle" jsonb,
	"ask_ref" text,
	"launched" boolean DEFAULT false NOT NULL,
	"messages" integer DEFAULT 0 NOT NULL,
	"last_message_at" timestamp,
	"working_at" timestamp,
	"idle_since" timestamp,
	"last_error" text,
	"cost_minor" integer,
	"currency" text,
	"last_seen_at" timestamp,
	"expires_at" timestamp NOT NULL,
	"stop_requested_at" timestamp,
	"finished_at" timestamp,
	"start_attempts" integer DEFAULT 0 NOT NULL,
	"stop_attempts" integer DEFAULT 0 NOT NULL,
	"stop_error" text,
	"next_attempt_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_agent_machine_settings" ADD CONSTRAINT "git_agent_machine_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_agent_machine_settings" ADD CONSTRAINT "git_agent_machine_settings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_agent_machine_settings" ADD CONSTRAINT "git_agent_machine_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_agent_machines" ADD CONSTRAINT "git_agent_machines_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_agent_machines" ADD CONSTRAINT "git_agent_machines_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_agent_machines" ADD CONSTRAINT "git_agent_machines_pull_request_id_git_pull_requests_issue_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."git_pull_requests"("issue_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_agent_machines" ADD CONSTRAINT "git_agent_machines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "git_agent_machines_pull_idx" ON "git_agent_machines" USING btree ("pull_request_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "git_agent_machines_live_idx" ON "git_agent_machines" USING btree ("pull_request_id") WHERE "git_agent_machines"."state" IN ('starting', 'running');--> statement-breakpoint
CREATE INDEX "git_agent_machines_state_idx" ON "git_agent_machines" USING btree ("state","next_attempt_at");--> statement-breakpoint
CREATE INDEX "git_agent_machines_org_idx" ON "git_agent_machines" USING btree ("organization_id","state");