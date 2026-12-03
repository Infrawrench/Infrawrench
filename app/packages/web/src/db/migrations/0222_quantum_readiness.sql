CREATE TABLE "git_static_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"pull_request_id" text NOT NULL,
	"version_id" text,
	"version_number" integer NOT NULL,
	"head_oid" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"check_kinds" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"results" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_expires_at" timestamp,
	"started_at" timestamp,
	"finished_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_crypto_assessments" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"scan_id" text NOT NULL,
	"asset_key" text,
	"asset_group" text,
	"verdict" text NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"migration_step" text,
	"model" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_crypto_assets" (
	"id" text PRIMARY KEY NOT NULL,
	"scan_id" text NOT NULL,
	"repository_id" text NOT NULL,
	"asset_key" text NOT NULL,
	"path" text NOT NULL,
	"line" integer NOT NULL,
	"column" integer DEFAULT 1 NOT NULL,
	"algorithm" text NOT NULL,
	"key_size" integer,
	"curve" text,
	"usage" text NOT NULL,
	"status" text NOT NULL,
	"priority" integer NOT NULL,
	"confidence" text NOT NULL,
	"rule_id" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "git_crypto_blob_results" (
	"repository_id" text NOT NULL,
	"blob_oid" text NOT NULL,
	"path" text NOT NULL,
	"scanner_version" text NOT NULL,
	"assets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"skipped" text,
	"bytes" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "git_crypto_blob_results_repository_id_blob_oid_path_scanner_version_pk" PRIMARY KEY("repository_id","blob_oid","path","scanner_version")
);
--> statement-breakpoint
CREATE TABLE "git_crypto_dismissals" (
	"repository_id" text NOT NULL,
	"asset_key" text NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"dismissed_by_user_id" text,
	"dismissed_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "git_crypto_dismissals_repository_id_asset_key_pk" PRIMARY KEY("repository_id","asset_key")
);
--> statement-breakpoint
CREATE TABLE "git_crypto_scans" (
	"id" text PRIMARY KEY NOT NULL,
	"repository_id" text NOT NULL,
	"commit_oid" text NOT NULL,
	"tree_oid" text,
	"scanner_version" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"trigger" text DEFAULT 'push' NOT NULL,
	"requested_by_user_id" text,
	"files_scanned" integer DEFAULT 0 NOT NULL,
	"assets_count" integer DEFAULT 0 NOT NULL,
	"caps_hit" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"skipped_counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_expires_at" timestamp,
	"started_at" timestamp,
	"finished_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "crypto_dismissals" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"asset_key" text NOT NULL,
	"reason" text,
	"dismissed_by" text,
	"dismissed_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "crypto_endpoint_probes" (
	"id" text PRIMARY KEY NOT NULL,
	"endpoint_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"checked_at" timestamp NOT NULL,
	"tls_version" text,
	"negotiated_group" text,
	"hybrid_supported" text,
	"pq_only_supported" boolean,
	"certificate_algorithm" text,
	"certificate_key_size" integer,
	"certificate_curve" text,
	"ssh_banner" text,
	"ssh_kex_algorithms" jsonb,
	"ssh_host_key_algorithms" jsonb,
	"error_class" text
);
--> statement-breakpoint
CREATE TABLE "crypto_endpoints" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"host" text NOT NULL,
	"port" integer NOT NULL,
	"protocol" text NOT NULL,
	"origin" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"resource_plugin_id" text,
	"resource_account_id" text,
	"resource_type_id" text,
	"resource_id" text,
	"resource_field" text,
	"resource_name" text,
	"resource_count" integer DEFAULT 0 NOT NULL,
	"created_by" text,
	"last_probe_started_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "crypto_settings" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"probing_enabled" boolean DEFAULT true NOT NULL,
	"default_new_classical_severity" text DEFAULT 'should-fix' NOT NULL,
	"last_discovery_at" timestamp,
	"discovered_omitted" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_review_settings" ADD COLUMN "static_checks" jsonb;--> statement-breakpoint
ALTER TABLE "git_review_settings" ADD COLUMN "static_check_options" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "git_review_settings" ADD COLUMN "review_point_options" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "git_static_runs" ADD CONSTRAINT "git_static_runs_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_static_runs" ADD CONSTRAINT "git_static_runs_pull_request_id_git_pull_requests_issue_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."git_pull_requests"("issue_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_static_runs" ADD CONSTRAINT "git_static_runs_version_id_git_branch_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."git_branch_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_crypto_assessments" ADD CONSTRAINT "git_crypto_assessments_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_crypto_assessments" ADD CONSTRAINT "git_crypto_assessments_scan_id_git_crypto_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."git_crypto_scans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_crypto_assets" ADD CONSTRAINT "git_crypto_assets_scan_id_git_crypto_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."git_crypto_scans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_crypto_assets" ADD CONSTRAINT "git_crypto_assets_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_crypto_blob_results" ADD CONSTRAINT "git_crypto_blob_results_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_crypto_dismissals" ADD CONSTRAINT "git_crypto_dismissals_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_crypto_dismissals" ADD CONSTRAINT "git_crypto_dismissals_dismissed_by_user_id_users_id_fk" FOREIGN KEY ("dismissed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_crypto_scans" ADD CONSTRAINT "git_crypto_scans_repository_id_git_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."git_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_crypto_scans" ADD CONSTRAINT "git_crypto_scans_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crypto_dismissals" ADD CONSTRAINT "crypto_dismissals_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crypto_dismissals" ADD CONSTRAINT "crypto_dismissals_dismissed_by_users_id_fk" FOREIGN KEY ("dismissed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crypto_endpoint_probes" ADD CONSTRAINT "crypto_endpoint_probes_endpoint_id_crypto_endpoints_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."crypto_endpoints"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crypto_endpoint_probes" ADD CONSTRAINT "crypto_endpoint_probes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crypto_endpoints" ADD CONSTRAINT "crypto_endpoints_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crypto_endpoints" ADD CONSTRAINT "crypto_endpoints_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crypto_settings" ADD CONSTRAINT "crypto_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "git_static_runs_version_idx" ON "git_static_runs" USING btree ("pull_request_id","version_id");--> statement-breakpoint
CREATE INDEX "git_static_runs_active_idx" ON "git_static_runs" USING btree ("status","created_at") WHERE "git_static_runs"."status" in ('queued', 'running');--> statement-breakpoint
CREATE INDEX "git_crypto_assessments_scan_idx" ON "git_crypto_assessments" USING btree ("scan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "git_crypto_assessments_asset_idx" ON "git_crypto_assessments" USING btree ("scan_id","asset_key") WHERE "git_crypto_assessments"."asset_key" is not null;--> statement-breakpoint
CREATE INDEX "git_crypto_assets_scan_path_idx" ON "git_crypto_assets" USING btree ("scan_id","path","line");--> statement-breakpoint
CREATE INDEX "git_crypto_assets_scan_key_idx" ON "git_crypto_assets" USING btree ("scan_id","asset_key");--> statement-breakpoint
CREATE INDEX "git_crypto_scans_repository_idx" ON "git_crypto_scans" USING btree ("repository_id","created_at");--> statement-breakpoint
CREATE INDEX "git_crypto_scans_active_idx" ON "git_crypto_scans" USING btree ("status","created_at") WHERE "git_crypto_scans"."status" in ('queued', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "crypto_dismissals_asset_idx" ON "crypto_dismissals" USING btree ("organization_id","asset_key");--> statement-breakpoint
CREATE INDEX "crypto_endpoint_probes_endpoint_idx" ON "crypto_endpoint_probes" USING btree ("endpoint_id","checked_at");--> statement-breakpoint
CREATE INDEX "crypto_endpoint_probes_org_idx" ON "crypto_endpoint_probes" USING btree ("organization_id","checked_at");--> statement-breakpoint
CREATE UNIQUE INDEX "crypto_endpoints_target_idx" ON "crypto_endpoints" USING btree ("organization_id","host","port","protocol");--> statement-breakpoint
CREATE INDEX "crypto_endpoints_due_idx" ON "crypto_endpoints" USING btree ("enabled","last_probe_started_at");