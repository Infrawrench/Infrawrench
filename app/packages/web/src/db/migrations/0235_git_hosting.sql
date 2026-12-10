CREATE TABLE "git_container_images" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"name" text NOT NULL,
	"name_lower" text NOT NULL,
	"total_bytes" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_container_manifests" (
	"id" text PRIMARY KEY NOT NULL,
	"image_id" text NOT NULL,
	"digest" text NOT NULL,
	"media_type" text NOT NULL,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"total_layer_bytes" bigint DEFAULT 0 NOT NULL,
	"r2_key" text NOT NULL,
	"platforms" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pushed_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_container_tags" (
	"id" text PRIMARY KEY NOT NULL,
	"image_id" text NOT NULL,
	"tag" text NOT NULL,
	"manifest_id" text NOT NULL,
	"digest" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_hosting_branches" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"branch_name" text NOT NULL,
	"preview_slug" text NOT NULL,
	"preview_url" text NOT NULL,
	"neon_branch_id" text,
	"neon_endpoint_host" text,
	"encrypted_db_url" text,
	"db_url_iv" text,
	"hyperdrive_config_id" text,
	"active_deployment_id" text,
	"is_external" boolean DEFAULT false NOT NULL,
	"last_deployed_at" timestamp,
	"expires_at" timestamp,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_hosting_custom_domains" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"hostname" text NOT NULL,
	"hostname_lower" text NOT NULL,
	"branch_name" text,
	"cf_custom_hostname_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"ssl_status" text DEFAULT 'initializing' NOT NULL,
	"cname_target" text DEFAULT 'fallback.ombudpreviews.com' NOT NULL,
	"verification_records" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_error" text,
	"last_checked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_hosting_databases" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"binding" text DEFAULT 'HYPERDRIVE' NOT NULL,
	"provider" text DEFAULT 'neon' NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"neon_project_id" text,
	"neon_branch_id" text,
	"neon_endpoint_host" text,
	"encrypted_connection_url" text,
	"connection_url_iv" text,
	"hyperdrive_config_id" text,
	"hyperdrive_caching" boolean DEFAULT true NOT NULL,
	"hyperdrive_max_age_seconds" integer,
	"ejected" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_hosting_deployments" (
	"id" text PRIMARY KEY NOT NULL,
	"short_id" text NOT NULL,
	"project_id" text NOT NULL,
	"branch_name" text NOT NULL,
	"is_production" boolean DEFAULT false NOT NULL,
	"is_external" boolean DEFAULT false NOT NULL,
	"commit_sha" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"runtime" text DEFAULT 'worker' NOT NULL,
	"approved_by_user_id" text,
	"approved_at" timestamp,
	"preview_url" text NOT NULL,
	"deployment_url" text NOT NULL,
	"cf_worker_script" text,
	"cf_version_id" text,
	"aws_lambda_version" text,
	"aws_lambda_alias" text,
	"aws_lambda_url" text,
	"native_routes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"container_image_ref" text,
	"container_image_digest" text,
	"migration_status" text DEFAULT 'none' NOT NULL,
	"migration_log" text,
	"build_log" text,
	"ci_run_id" text,
	"skew_expires_at" timestamp,
	"config_snapshot" jsonb,
	"triggered_by_user_id" text,
	"error_message" text,
	"started_at" timestamp,
	"finished_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_hosting_ejections" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"selection_json" jsonb NOT NULL,
	"plan_json" jsonb NOT NULL,
	"progress_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"started_by_user_id" text,
	"error_message" text,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "git_hosting_env_vars" (
	"id" text PRIMARY KEY NOT NULL,
	"project_id" text NOT NULL,
	"environment" text DEFAULT 'all' NOT NULL,
	"key" text NOT NULL,
	"encrypted_value" text NOT NULL,
	"value_iv" text NOT NULL,
	"is_secret" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_hosting_projects" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"organization_id" text,
	"slug" text NOT NULL,
	"slug_lower" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"config_path" text DEFAULT '.infrawrench/deploy.yml' NOT NULL,
	"framework" text,
	"runtime" text DEFAULT 'worker' NOT NULL,
	"auto_deploy_production" boolean DEFAULT true NOT NULL,
	"auto_deploy_previews" boolean DEFAULT true NOT NULL,
	"external_previews_require_approval" boolean DEFAULT true NOT NULL,
	"preview_protection" text DEFAULT 'auto' NOT NULL,
	"preview_password_hash" text,
	"skew_protection_enabled" boolean DEFAULT true NOT NULL,
	"skew_max_age_seconds" integer DEFAULT 86400 NOT NULL,
	"retained_versions" integer DEFAULT 10 NOT NULL,
	"cloudflare_account_id" text,
	"neon_account_id" text,
	"aws_account_id" text,
	"eject_status" text DEFAULT 'managed' NOT NULL,
	"ejected_at" timestamp,
	"cf_dispatch_namespace" text,
	"cf_worker_name" text,
	"neon_project_id" text,
	"neon_region" text,
	"neon_default_branch_id" text,
	"aws_lambda_function_name" text,
	"aws_lambda_function_arn" text,
	"aws_ecr_repo_uri" text,
	"aws_region" text,
	"active_production_deployment_id" text,
	"limits_override" jsonb,
	"last_analysis" jsonb,
	"last_deployed_at" timestamp,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_hosting_usage_samples" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"project_id" text,
	"hour" timestamp NOT NULL,
	"component" text NOT NULL,
	"quantity" double precision DEFAULT 0 NOT NULL,
	"billable_quantity" double precision DEFAULT 0 NOT NULL,
	"estimated_cost_micros" bigint DEFAULT 0 NOT NULL,
	"reported_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "org_hosting_settings" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"neon_min_cu" double precision DEFAULT 0.25 NOT NULL,
	"neon_max_cu" double precision DEFAULT 2 NOT NULL,
	"neon_suspend_timeout_seconds" integer DEFAULT 300 NOT NULL,
	"neon_max_storage_gb" integer DEFAULT 10 NOT NULL,
	"neon_max_preview_branches" integer DEFAULT 10 NOT NULL,
	"neon_preview_branch_ttl_hours" integer DEFAULT 168 NOT NULL,
	"neon_monthly_budget_cents" integer,
	"neon_region" text DEFAULT 'aws-us-east-2' NOT NULL,
	"aws_memory_mb" integer DEFAULT 1024 NOT NULL,
	"aws_timeout_seconds" integer DEFAULT 30 NOT NULL,
	"aws_max_concurrency" integer DEFAULT 25 NOT NULL,
	"aws_snapstart_enabled" boolean DEFAULT true NOT NULL,
	"aws_region" text DEFAULT 'us-east-2' NOT NULL,
	"aws_monthly_budget_cents" integer,
	"skew_protection_max_age_seconds" integer DEFAULT 86400 NOT NULL,
	"max_retained_versions" integer DEFAULT 10 NOT NULL,
	"default_preview_protection" text DEFAULT 'auto' NOT NULL,
	"monthly_hosting_budget_cents" integer,
	"updated_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_container_images" ADD CONSTRAINT "git_container_images_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_container_manifests" ADD CONSTRAINT "git_container_manifests_image_id_git_container_images_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."git_container_images"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_container_manifests" ADD CONSTRAINT "git_container_manifests_pushed_by_user_id_users_id_fk" FOREIGN KEY ("pushed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_container_tags" ADD CONSTRAINT "git_container_tags_image_id_git_container_images_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."git_container_images"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_container_tags" ADD CONSTRAINT "git_container_tags_manifest_id_git_container_manifests_id_fk" FOREIGN KEY ("manifest_id") REFERENCES "public"."git_container_manifests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_branches" ADD CONSTRAINT "git_hosting_branches_project_id_git_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."git_hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_custom_domains" ADD CONSTRAINT "git_hosting_custom_domains_project_id_git_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."git_hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_databases" ADD CONSTRAINT "git_hosting_databases_project_id_git_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."git_hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_deployments" ADD CONSTRAINT "git_hosting_deployments_project_id_git_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."git_hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_deployments" ADD CONSTRAINT "git_hosting_deployments_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_deployments" ADD CONSTRAINT "git_hosting_deployments_triggered_by_user_id_users_id_fk" FOREIGN KEY ("triggered_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_ejections" ADD CONSTRAINT "git_hosting_ejections_project_id_git_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."git_hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_ejections" ADD CONSTRAINT "git_hosting_ejections_started_by_user_id_users_id_fk" FOREIGN KEY ("started_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_env_vars" ADD CONSTRAINT "git_hosting_env_vars_project_id_git_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."git_hosting_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_projects" ADD CONSTRAINT "git_hosting_projects_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_projects" ADD CONSTRAINT "git_hosting_projects_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_projects" ADD CONSTRAINT "git_hosting_projects_cloudflare_account_id_accounts_id_fk" FOREIGN KEY ("cloudflare_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_projects" ADD CONSTRAINT "git_hosting_projects_neon_account_id_accounts_id_fk" FOREIGN KEY ("neon_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_projects" ADD CONSTRAINT "git_hosting_projects_aws_account_id_accounts_id_fk" FOREIGN KEY ("aws_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_projects" ADD CONSTRAINT "git_hosting_projects_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_usage_samples" ADD CONSTRAINT "git_hosting_usage_samples_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_hosting_usage_samples" ADD CONSTRAINT "git_hosting_usage_samples_project_id_git_hosting_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."git_hosting_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_hosting_settings" ADD CONSTRAINT "org_hosting_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_hosting_settings" ADD CONSTRAINT "org_hosting_settings_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "git_container_images_repo_name_idx" ON "git_container_images" USING btree ("repository_id","name_lower");--> statement-breakpoint
CREATE UNIQUE INDEX "git_container_manifests_image_digest_idx" ON "git_container_manifests" USING btree ("image_id","digest");--> statement-breakpoint
CREATE UNIQUE INDEX "git_container_tags_image_tag_idx" ON "git_container_tags" USING btree ("image_id","tag");--> statement-breakpoint
CREATE UNIQUE INDEX "git_hosting_branches_project_branch_idx" ON "git_hosting_branches" USING btree ("project_id","branch_name");--> statement-breakpoint
CREATE UNIQUE INDEX "git_hosting_branches_project_slug_idx" ON "git_hosting_branches" USING btree ("project_id","preview_slug");--> statement-breakpoint
CREATE INDEX "git_hosting_branches_active_idx" ON "git_hosting_branches" USING btree ("project_id","expires_at") WHERE "git_hosting_branches"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "git_hosting_custom_domains_hostname_idx" ON "git_hosting_custom_domains" USING btree ("hostname_lower");--> statement-breakpoint
CREATE INDEX "git_hosting_custom_domains_project_idx" ON "git_hosting_custom_domains" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "git_hosting_databases_project_idx" ON "git_hosting_databases" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "git_hosting_databases_project_binding_idx" ON "git_hosting_databases" USING btree ("project_id","binding");--> statement-breakpoint
CREATE UNIQUE INDEX "git_hosting_deployments_project_short_idx" ON "git_hosting_deployments" USING btree ("project_id","short_id");--> statement-breakpoint
CREATE INDEX "git_hosting_deployments_project_created_idx" ON "git_hosting_deployments" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "git_hosting_deployments_project_branch_idx" ON "git_hosting_deployments" USING btree ("project_id","branch_name","created_at");--> statement-breakpoint
CREATE INDEX "git_hosting_deployments_skew_idx" ON "git_hosting_deployments" USING btree ("status","skew_expires_at");--> statement-breakpoint
CREATE INDEX "git_hosting_ejections_project_idx" ON "git_hosting_ejections" USING btree ("project_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "git_hosting_env_vars_unique_idx" ON "git_hosting_env_vars" USING btree ("project_id","environment","key");--> statement-breakpoint
CREATE UNIQUE INDEX "git_hosting_projects_repo_idx" ON "git_hosting_projects" USING btree ("repository_id");--> statement-breakpoint
CREATE UNIQUE INDEX "git_hosting_projects_slug_idx" ON "git_hosting_projects" USING btree ("slug_lower");--> statement-breakpoint
CREATE INDEX "git_hosting_projects_org_idx" ON "git_hosting_projects" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "git_hosting_usage_org_hour_idx" ON "git_hosting_usage_samples" USING btree ("organization_id","hour","component");--> statement-breakpoint
CREATE INDEX "git_hosting_usage_unreported_idx" ON "git_hosting_usage_samples" USING btree ("hour") WHERE "git_hosting_usage_samples"."reported_at" IS NULL;