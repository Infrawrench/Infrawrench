CREATE TABLE "wakebox_threads" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"machine_id" text NOT NULL,
	"title" text DEFAULT 'New thread' NOT NULL,
	"model_override" text,
	"system_prompt_override" text,
	"metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"message_count" integer DEFAULT 0 NOT NULL,
	"last_message_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wakebox_agent_runs" ADD COLUMN "thread_id" text;--> statement-breakpoint
ALTER TABLE "wakebox_agent_runs" ADD COLUMN "prompt_full" text;--> statement-breakpoint
ALTER TABLE "wakebox_agents" ADD COLUMN "period_awake_seconds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "wakebox_agents" ADD COLUMN "period_awake_month" text;--> statement-breakpoint
ALTER TABLE "wakebox_threads" ADD CONSTRAINT "wakebox_threads_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_threads" ADD CONSTRAINT "wakebox_threads_machine_id_wakebox_agents_id_fk" FOREIGN KEY ("machine_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wakebox_threads_machine_updated_idx" ON "wakebox_threads" USING btree ("machine_id","updated_at");--> statement-breakpoint
CREATE INDEX "wakebox_threads_org_idx" ON "wakebox_threads" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "wakebox_agent_runs" ADD CONSTRAINT "wakebox_agent_runs_thread_id_wakebox_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."wakebox_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wakebox_agent_runs_thread_created_idx" ON "wakebox_agent_runs" USING btree ("thread_id","created_at");