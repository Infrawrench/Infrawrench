CREATE TABLE "hosting_database_branches" (
	"id" text PRIMARY KEY NOT NULL,
	"database_id" text NOT NULL,
	"environment_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"resource_id" text,
	"status" text NOT NULL,
	"status_message" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_database_usage" (
	"database_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"hour" timestamp NOT NULL,
	"storage_gb" double precision NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_databases" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"source" text NOT NULL,
	"plugin_id" text NOT NULL,
	"account_id" text,
	"provisioning_account_id" text,
	"resource_type_id" text NOT NULL,
	"resource_id" text,
	"region" text,
	"preview_strategy" text NOT NULL,
	"status" text NOT NULL,
	"status_message" text,
	"final_backup_until" timestamp,
	"next_check_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_deployments" (
	"id" text PRIMARY KEY NOT NULL,
	"release_id" text NOT NULL,
	"environment_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"service_id" text NOT NULL,
	"placement_key" text NOT NULL,
	"runtime" text NOT NULL,
	"plugin_id" text,
	"account_id" text,
	"region" text,
	"handle" jsonb NOT NULL,
	"status" text NOT NULL,
	"status_message" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"pruned_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "hosting_domains" (
	"id" text PRIMARY KEY NOT NULL,
	"environment_id" text NOT NULL,
	"project_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"hostname" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"verification" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"provider_id" text,
	"status_message" text,
	"next_check_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_environments" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"branch" text,
	"kind" text NOT NULL,
	"location" jsonb NOT NULL,
	"current_release_id" text,
	"hostname" text NOT NULL,
	"skew_window_hours" integer DEFAULT 24 NOT NULL,
	"release_weights" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pins_revoked_before" timestamp,
	"deleting_at" timestamp,
	"router_version" integer DEFAULT 0 NOT NULL,
	"published_router_version" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "hosting_environments_skew_range" CHECK ("hosting_environments"."skew_window_hours" >= 0 AND "hosting_environments"."skew_window_hours" <= 720)
);
--> statement-breakpoint
CREATE TABLE "hosting_instance_usage" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"environment_id" text NOT NULL,
	"release_id" text NOT NULL,
	"service_id" text NOT NULL,
	"site" text NOT NULL,
	"at" timestamp NOT NULL,
	"instances" integer NOT NULL,
	"cpu_ms" double precision NOT NULL,
	"memory_gb_seconds" double precision NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_log_lines" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"environment_id" text NOT NULL,
	"release_id" text,
	"service_name" text,
	"placement_key" text,
	"level" text NOT NULL,
	"source" text NOT NULL,
	"message" text NOT NULL,
	"request" jsonb,
	"at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_projects" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"repository" text,
	"production_branch" text DEFAULT 'main' NOT NULL,
	"canvas" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by_user_id" text,
	"deleting_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_releases" (
	"id" text PRIMARY KEY NOT NULL,
	"environment_id" text NOT NULL,
	"project_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"number" integer NOT NULL,
	"status" text NOT NULL,
	"trigger" text NOT NULL,
	"commit_sha" text,
	"commit_message" text,
	"branch" text,
	"created_by_user_id" text,
	"created_by" text,
	"source_release_id" text,
	"plan_only" boolean DEFAULT false NOT NULL,
	"revoke_pins" boolean DEFAULT false NOT NULL,
	"steps" jsonb NOT NULL,
	"targets" jsonb NOT NULL,
	"plan" jsonb,
	"plan_input" jsonb,
	"route_table" jsonb,
	"variables" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"artifacts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"build_run_id" text,
	"error" text,
	"live_at" timestamp,
	"live_ended_at" timestamp,
	"retained_until" timestamp,
	"next_step_at" timestamp,
	"claimed_until" timestamp,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_router_credentials" (
	"credential_key" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"account_id" text,
	"deployment_id" text,
	"expires_at" timestamp NOT NULL,
	"refreshed_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_routes" (
	"id" text PRIMARY KEY NOT NULL,
	"environment_id" text NOT NULL,
	"project_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"host" text,
	"path" text NOT NULL,
	"methods" jsonb,
	"targets" jsonb NOT NULL,
	"fallback" jsonb,
	"requirements" jsonb,
	"order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_services" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"shape" text NOT NULL,
	"build" jsonb NOT NULL,
	"scaling" jsonb NOT NULL,
	"port" integer,
	"health_check" jsonb,
	"schedule" text,
	"placement" jsonb NOT NULL,
	"location" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_usage_minutes" (
	"organization_id" text NOT NULL,
	"environment_id" text NOT NULL,
	"release_id" text,
	"route_id" text NOT NULL,
	"placement_key" text NOT NULL,
	"minute" timestamp NOT NULL,
	"requests" bigint DEFAULT 0 NOT NULL,
	"errors" bigint DEFAULT 0 NOT NULL,
	"duration_ms_total" double precision DEFAULT 0 NOT NULL,
	"p50_ms" double precision,
	"p95_ms" double precision,
	"cpu_ms" double precision DEFAULT 0 NOT NULL,
	"egress_bytes" double precision DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_usage_reports" (
	"organization_id" text NOT NULL,
	"meter" text NOT NULL,
	"day" text NOT NULL,
	"quantity" double precision NOT NULL,
	"reported_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosting_variables" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"environment_id" text,
	"service_id" text,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"plain_value" text,
	"sealed_value" text,
	"database_id" text,
	"database_output" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "hosting_variables_value_shape" CHECK (("hosting_variables"."kind" = 'plain' AND "hosting_variables"."plain_value" IS NOT NULL) OR ("hosting_variables"."kind" = 'secret' AND "hosting_variables"."sealed_value" IS NOT NULL) OR ("hosting_variables"."kind" = 'database' AND "hosting_variables"."database_id" IS NOT NULL AND "hosting_variables"."database_output" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "hosting_database_branches" ADD CONSTRAINT "hosting_database_branches_database_id_hosting_databases_id_fk" FOREIGN KEY ("database_id") REFERENCES "public"."hosting_databases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_database_branches" ADD CONSTRAINT "hosting_database_branches_environment_id_hosting_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."hosting_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_database_branches" ADD CONSTRAINT "hosting_database_branches_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_database_usage" ADD CONSTRAINT "hosting_database_usage_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_databases" ADD CONSTRAINT "hosting_databases_project_id_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_databases" ADD CONSTRAINT "hosting_databases_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_databases" ADD CONSTRAINT "hosting_databases_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_deployments" ADD CONSTRAINT "hosting_deployments_release_id_hosting_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."hosting_releases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_deployments" ADD CONSTRAINT "hosting_deployments_environment_id_hosting_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."hosting_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_deployments" ADD CONSTRAINT "hosting_deployments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_deployments" ADD CONSTRAINT "hosting_deployments_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_domains" ADD CONSTRAINT "hosting_domains_environment_id_hosting_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."hosting_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_domains" ADD CONSTRAINT "hosting_domains_project_id_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_domains" ADD CONSTRAINT "hosting_domains_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_environments" ADD CONSTRAINT "hosting_environments_project_id_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_environments" ADD CONSTRAINT "hosting_environments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_instance_usage" ADD CONSTRAINT "hosting_instance_usage_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_instance_usage" ADD CONSTRAINT "hosting_instance_usage_environment_id_hosting_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."hosting_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_log_lines" ADD CONSTRAINT "hosting_log_lines_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_log_lines" ADD CONSTRAINT "hosting_log_lines_environment_id_hosting_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."hosting_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_projects" ADD CONSTRAINT "hosting_projects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_projects" ADD CONSTRAINT "hosting_projects_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_releases" ADD CONSTRAINT "hosting_releases_environment_id_hosting_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."hosting_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_releases" ADD CONSTRAINT "hosting_releases_project_id_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_releases" ADD CONSTRAINT "hosting_releases_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_releases" ADD CONSTRAINT "hosting_releases_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_router_credentials" ADD CONSTRAINT "hosting_router_credentials_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_router_credentials" ADD CONSTRAINT "hosting_router_credentials_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_routes" ADD CONSTRAINT "hosting_routes_environment_id_hosting_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."hosting_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_routes" ADD CONSTRAINT "hosting_routes_project_id_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_routes" ADD CONSTRAINT "hosting_routes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_services" ADD CONSTRAINT "hosting_services_project_id_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_services" ADD CONSTRAINT "hosting_services_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_usage_minutes" ADD CONSTRAINT "hosting_usage_minutes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_usage_minutes" ADD CONSTRAINT "hosting_usage_minutes_environment_id_hosting_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."hosting_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_usage_reports" ADD CONSTRAINT "hosting_usage_reports_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_variables" ADD CONSTRAINT "hosting_variables_project_id_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_variables" ADD CONSTRAINT "hosting_variables_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_variables" ADD CONSTRAINT "hosting_variables_environment_id_hosting_environments_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."hosting_environments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_variables" ADD CONSTRAINT "hosting_variables_service_id_hosting_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."hosting_services"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosting_variables" ADD CONSTRAINT "hosting_variables_database_id_hosting_databases_id_fk" FOREIGN KEY ("database_id") REFERENCES "public"."hosting_databases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_database_branches_unique" ON "hosting_database_branches" USING btree ("database_id","environment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_database_usage_unique" ON "hosting_database_usage" USING btree ("database_id","hour");--> statement-breakpoint
CREATE INDEX "hosting_database_usage_org_hour_idx" ON "hosting_database_usage" USING btree ("organization_id","hour");--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_databases_project_name_unique" ON "hosting_databases" USING btree ("project_id","name");--> statement-breakpoint
CREATE INDEX "hosting_databases_next_check_idx" ON "hosting_databases" USING btree ("next_check_at");--> statement-breakpoint
CREATE INDEX "hosting_deployments_release_idx" ON "hosting_deployments" USING btree ("release_id");--> statement-breakpoint
CREATE INDEX "hosting_deployments_status_idx" ON "hosting_deployments" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_domains_hostname_unique" ON "hosting_domains" USING btree ("hostname");--> statement-breakpoint
CREATE INDEX "hosting_domains_environment_idx" ON "hosting_domains" USING btree ("environment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_environments_project_name_unique" ON "hosting_environments" USING btree ("project_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_environments_hostname_unique" ON "hosting_environments" USING btree ("hostname");--> statement-breakpoint
CREATE INDEX "hosting_environments_branch_idx" ON "hosting_environments" USING btree ("project_id","branch");--> statement-breakpoint
CREATE INDEX "hosting_instance_usage_org_at_idx" ON "hosting_instance_usage" USING btree ("organization_id","at");--> statement-breakpoint
CREATE INDEX "hosting_instance_usage_service_at_idx" ON "hosting_instance_usage" USING btree ("service_id","at");--> statement-breakpoint
CREATE INDEX "hosting_log_lines_environment_at_idx" ON "hosting_log_lines" USING btree ("environment_id","at","id");--> statement-breakpoint
CREATE INDEX "hosting_log_lines_at_idx" ON "hosting_log_lines" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_projects_org_slug_unique" ON "hosting_projects" USING btree ("organization_id","slug");--> statement-breakpoint
CREATE INDEX "hosting_projects_repository_idx" ON "hosting_projects" USING btree ("repository");--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_releases_environment_number_unique" ON "hosting_releases" USING btree ("environment_id","number");--> statement-breakpoint
CREATE INDEX "hosting_releases_environment_status_idx" ON "hosting_releases" USING btree ("environment_id","status");--> statement-breakpoint
CREATE INDEX "hosting_releases_due_idx" ON "hosting_releases" USING btree ("status","next_step_at");--> statement-breakpoint
CREATE INDEX "hosting_releases_commit_idx" ON "hosting_releases" USING btree ("project_id","commit_sha");--> statement-breakpoint
CREATE INDEX "hosting_routes_environment_idx" ON "hosting_routes" USING btree ("environment_id","order");--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_services_project_name_unique" ON "hosting_services" USING btree ("project_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_usage_minutes_unique" ON "hosting_usage_minutes" USING btree ("environment_id","route_id","placement_key","minute");--> statement-breakpoint
CREATE INDEX "hosting_usage_minutes_org_minute_idx" ON "hosting_usage_minutes" USING btree ("organization_id","minute");--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_usage_reports_unique" ON "hosting_usage_reports" USING btree ("organization_id","meter","day");--> statement-breakpoint
CREATE INDEX "hosting_usage_reports_unreported_idx" ON "hosting_usage_reports" USING btree ("reported_at");--> statement-breakpoint
CREATE UNIQUE INDEX "hosting_variables_scope_name_unique" ON "hosting_variables" USING btree ("project_id",coalesce("environment_id", ''),coalesce("service_id", ''),"name");