CREATE TABLE "code_crypto_assessments" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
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
CREATE TABLE "code_crypto_assets" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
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
CREATE TABLE "code_crypto_blob_results" (
	"organization_id" text NOT NULL,
	"repository_id" text NOT NULL,
	"blob_sha" text NOT NULL,
	"path" text NOT NULL,
	"scanner_version" text NOT NULL,
	"assets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"skipped" text,
	"bytes" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "code_crypto_blob_results_pk" PRIMARY KEY("organization_id","repository_id","blob_sha","path","scanner_version")
);
--> statement-breakpoint
CREATE TABLE "code_crypto_dismissals" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"repo" text NOT NULL,
	"asset_key" text NOT NULL,
	"reason" text,
	"dismissed_by" text,
	"dismissed_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "code_crypto_repositories" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"installation_id" integer NOT NULL,
	"repo" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"default_branch" text,
	"head_sha" text,
	"last_checked_at" timestamp,
	"last_error" text,
	"scan_requested_at" timestamp,
	"scan_requested_by_user_id" text,
	"created_by_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "code_crypto_scans" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"repository_id" text NOT NULL,
	"commit_sha" text NOT NULL,
	"branch" text NOT NULL,
	"scanner_version" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"trigger" text DEFAULT 'push' NOT NULL,
	"requested_by_user_id" text,
	"files_scanned" integer DEFAULT 0 NOT NULL,
	"assets_count" integer DEFAULT 0 NOT NULL,
	"caps_hit" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"skipped_counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_expires_at" timestamp,
	"started_at" timestamp DEFAULT now() NOT NULL,
	"finished_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "code_crypto_settings" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"pr_check_enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "code_crypto_assessments" ADD CONSTRAINT "code_crypto_assessments_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_assessments" ADD CONSTRAINT "code_crypto_assessments_repository_id_code_crypto_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."code_crypto_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_assessments" ADD CONSTRAINT "code_crypto_assessments_scan_id_code_crypto_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."code_crypto_scans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_assets" ADD CONSTRAINT "code_crypto_assets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_assets" ADD CONSTRAINT "code_crypto_assets_scan_id_code_crypto_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."code_crypto_scans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_assets" ADD CONSTRAINT "code_crypto_assets_repository_id_code_crypto_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."code_crypto_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_blob_results" ADD CONSTRAINT "code_crypto_blob_results_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_blob_results" ADD CONSTRAINT "code_crypto_blob_results_repository_id_code_crypto_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."code_crypto_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_dismissals" ADD CONSTRAINT "code_crypto_dismissals_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_dismissals" ADD CONSTRAINT "code_crypto_dismissals_dismissed_by_users_id_fk" FOREIGN KEY ("dismissed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_repositories" ADD CONSTRAINT "code_crypto_repositories_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_repositories" ADD CONSTRAINT "code_crypto_repositories_scan_requested_by_user_id_users_id_fk" FOREIGN KEY ("scan_requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_repositories" ADD CONSTRAINT "code_crypto_repositories_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_scans" ADD CONSTRAINT "code_crypto_scans_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_scans" ADD CONSTRAINT "code_crypto_scans_repository_id_code_crypto_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."code_crypto_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_scans" ADD CONSTRAINT "code_crypto_scans_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "code_crypto_settings" ADD CONSTRAINT "code_crypto_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "code_crypto_assessments_scan_idx" ON "code_crypto_assessments" USING btree ("scan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "code_crypto_assessments_asset_idx" ON "code_crypto_assessments" USING btree ("scan_id","asset_key") WHERE "code_crypto_assessments"."asset_key" is not null;--> statement-breakpoint
CREATE INDEX "code_crypto_assets_scan_path_idx" ON "code_crypto_assets" USING btree ("scan_id","path","line");--> statement-breakpoint
CREATE INDEX "code_crypto_assets_org_idx" ON "code_crypto_assets" USING btree ("organization_id","scan_id");--> statement-breakpoint
CREATE UNIQUE INDEX "code_crypto_dismissals_asset_idx" ON "code_crypto_dismissals" USING btree ("organization_id","repo","asset_key");--> statement-breakpoint
CREATE UNIQUE INDEX "code_crypto_repositories_org_repo_idx" ON "code_crypto_repositories" USING btree ("organization_id","repo");--> statement-breakpoint
CREATE INDEX "code_crypto_repositories_due_idx" ON "code_crypto_repositories" USING btree ("enabled","last_checked_at");--> statement-breakpoint
CREATE INDEX "code_crypto_scans_repository_idx" ON "code_crypto_scans" USING btree ("repository_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "code_crypto_scans_running_idx" ON "code_crypto_scans" USING btree ("repository_id") WHERE "code_crypto_scans"."status" = 'running';