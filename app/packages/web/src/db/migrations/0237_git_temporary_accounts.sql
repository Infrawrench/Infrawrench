CREATE TABLE "git_temporary_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"namespace_id" text NOT NULL,
	"token_id" text,
	"claim_code_hash" text NOT NULL,
	"created_from_ip" text,
	"expires_at" timestamp NOT NULL,
	"claimed_by_user_id" text,
	"claimed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "git_temporary_accounts" ADD CONSTRAINT "git_temporary_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_temporary_accounts" ADD CONSTRAINT "git_temporary_accounts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_temporary_accounts" ADD CONSTRAINT "git_temporary_accounts_namespace_id_git_namespaces_id_fk" FOREIGN KEY ("namespace_id") REFERENCES "public"."git_namespaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_temporary_accounts" ADD CONSTRAINT "git_temporary_accounts_token_id_git_access_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."git_access_tokens"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "git_temporary_accounts" ADD CONSTRAINT "git_temporary_accounts_claimed_by_user_id_users_id_fk" FOREIGN KEY ("claimed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "git_temporary_accounts_claim_code_idx" ON "git_temporary_accounts" USING btree ("claim_code_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "git_temporary_accounts_user_idx" ON "git_temporary_accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "git_temporary_accounts_namespace_idx" ON "git_temporary_accounts" USING btree ("namespace_id");--> statement-breakpoint
CREATE INDEX "git_temporary_accounts_expires_idx" ON "git_temporary_accounts" USING btree ("expires_at") WHERE "git_temporary_accounts"."claimed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "git_temporary_accounts_ip_created_idx" ON "git_temporary_accounts" USING btree ("created_from_ip","created_at");