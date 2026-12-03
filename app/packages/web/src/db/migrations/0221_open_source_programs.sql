CREATE TABLE "open_source_programs" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"status" text NOT NULL,
	"installation_id" integer NOT NULL,
	"github_account_id" integer NOT NULL,
	"github_login" text NOT NULL,
	"repository_full_name" text NOT NULL,
	"stars" integer NOT NULL,
	"contributors" integer,
	"license" text NOT NULL,
	"granted_complimentary" boolean DEFAULT false NOT NULL,
	"verified_by_user_id" text,
	"verified_at" timestamp NOT NULL,
	"checked_at" timestamp NOT NULL,
	"next_check_at" timestamp NOT NULL,
	"ends_at" timestamp,
	"end_reason" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "open_source_programs" ADD CONSTRAINT "open_source_programs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "open_source_programs_org_unique" ON "open_source_programs" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "open_source_programs_github_account_live" ON "open_source_programs" USING btree ("github_account_id") WHERE "open_source_programs"."status" <> 'ended';--> statement-breakpoint
CREATE INDEX "open_source_programs_due_idx" ON "open_source_programs" USING btree ("next_check_at");