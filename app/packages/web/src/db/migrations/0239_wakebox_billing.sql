CREATE TABLE "wakebox_platform_usage_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" text,
	"kind" text NOT NULL,
	"gross_micro_usd" bigint NOT NULL,
	"billable_micro_usd" bigint NOT NULL,
	"stripe_event_identifier" text NOT NULL,
	"stripe_reported_at" timestamp,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_subscriptions" (
	"org_id" text PRIMARY KEY NOT NULL,
	"plan" text DEFAULT 'starter' NOT NULL,
	"status" text DEFAULT 'free' NOT NULL,
	"stripe_customer_id" text,
	"stripe_subscription_id" text,
	"stripe_platform_price_id" text,
	"included_credit_micro_usd" bigint DEFAULT 0 NOT NULL,
	"included_agents" integer DEFAULT 3 NOT NULL,
	"current_period_start" timestamp,
	"current_period_end" timestamp,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wakebox_platform_usage_outbox" ADD CONSTRAINT "wakebox_platform_usage_outbox_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_platform_usage_outbox" ADD CONSTRAINT "wakebox_platform_usage_outbox_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_subscriptions" ADD CONSTRAINT "wakebox_subscriptions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "wakebox_platform_usage_ident_uidx" ON "wakebox_platform_usage_outbox" USING btree ("stripe_event_identifier");--> statement-breakpoint
CREATE INDEX "wakebox_platform_usage_org_created_idx" ON "wakebox_platform_usage_outbox" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "wakebox_subscriptions_customer_idx" ON "wakebox_subscriptions" USING btree ("stripe_customer_id");--> statement-breakpoint
CREATE INDEX "wakebox_subscriptions_sub_idx" ON "wakebox_subscriptions" USING btree ("stripe_subscription_id");