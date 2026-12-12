CREATE TABLE "wakebox_agent_repo_bindings" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"provider" text NOT NULL,
	"repo_owner" text NOT NULL,
	"repo_name" text NOT NULL,
	"repo_external_id" text,
	"default_branch" text DEFAULT 'main' NOT NULL,
	"target_path" text DEFAULT '/workspace/repo' NOT NULL,
	"permissions" text DEFAULT 'read' NOT NULL,
	"allowed_push_ref_prefix" text,
	"last_synced_at" timestamp,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_agent_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"org_id" text NOT NULL,
	"session_id" text,
	"schedule_id" text,
	"trigger" text DEFAULT 'api' NOT NULL,
	"model" text NOT NULL,
	"prompt_preview" text NOT NULL,
	"output_text" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_message" text,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cached_tokens" integer DEFAULT 0 NOT NULL,
	"reasoning_tokens" integer DEFAULT 0 NOT NULL,
	"cost_micro_usd" bigint DEFAULT 0 NOT NULL,
	"compute_active_ms" integer DEFAULT 0 NOT NULL,
	"tool_calls_count" integer DEFAULT 0 NOT NULL,
	"stripe_customer_id" text,
	"started_at" timestamp,
	"completed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_agent_schedules" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"cron_expression" text,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"run_at" timestamp,
	"prompt" text NOT NULL,
	"model_override" text,
	"max_cost_micro_usd" integer,
	"session_mode" text DEFAULT 'new_session' NOT NULL,
	"overlap_policy" text DEFAULT 'skip' NOT NULL,
	"callback_url" text,
	"locked" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"origin" text DEFAULT 'customer' NOT NULL,
	"next_run_at" timestamp,
	"last_run_at" timestamp,
	"last_status" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_agent_secrets" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"name" text NOT NULL,
	"target" text DEFAULT 'file' NOT NULL,
	"format" text DEFAULT 'raw' NOT NULL,
	"mount_alias" text,
	"file_mode" text DEFAULT '0400' NOT NULL,
	"http_host_allowlist" text,
	"http_header_name" text,
	"secret_ref_id" text,
	"ciphertext" text,
	"iv" text,
	"version" integer DEFAULT 1 NOT NULL,
	"expires_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_agent_tools" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"input_schema_json" jsonb NOT NULL,
	"webhook_json" jsonb NOT NULL,
	"policy_json" jsonb DEFAULT '{"maxCallsPerMinute":30,"maxResponseBytes":65536,"requireApproval":false}'::jsonb NOT NULL,
	"signing_secret_ciphertext" text,
	"signing_secret_iv" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_agents" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"runtime_mode" text DEFAULT 'managed' NOT NULL,
	"instance_tier" text DEFAULT 'basic' NOT NULL,
	"runner_id" text,
	"model" text NOT NULL,
	"provider_key_id" text,
	"system_prompt" text DEFAULT '' NOT NULL,
	"egress_policy" text DEFAULT 'public_internet' NOT NULL,
	"builtin_tools_json" jsonb DEFAULT '{"bash":true,"read":true,"write":true,"edit":true,"webfetch":true}'::jsonb NOT NULL,
	"sleep_policy_json" jsonb DEFAULT '{"idleTimeoutSeconds":120,"checkpointIntervalSeconds":300}'::jsonb NOT NULL,
	"budget_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"scheduling_policy_json" jsonb DEFAULT '{"allowAgentSelfSchedule":false,"maxSchedules":10,"minIntervalSeconds":300,"maxRunsPerDay":48}'::jsonb NOT NULL,
	"memory_policy_json" jsonb DEFAULT '{"enabled":true,"agentAccess":"read_write","endUserAccess":"read_write","orgAccess":"read_only","maxMemories":1000,"maxBytesPerMemory":16384,"maxPinnedTokens":2000}'::jsonb NOT NULL,
	"billing_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'sleeping' NOT NULL,
	"active_wake_epoch" integer DEFAULT 0 NOT NULL,
	"active_session_id" text,
	"last_woke_at" timestamp,
	"last_slept_at" timestamp,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_alert_channels" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"type" text NOT NULL,
	"config_ciphertext" text NOT NULL,
	"config_iv" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_alert_events" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" text,
	"rule_id" text,
	"signal" text NOT NULL,
	"state" text DEFAULT 'firing' NOT NULL,
	"summary" text NOT NULL,
	"details_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"resolved_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_alert_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" text,
	"name" text NOT NULL,
	"signal" text NOT NULL,
	"threshold_json" jsonb NOT NULL,
	"auto_action" text DEFAULT 'none' NOT NULL,
	"cooldown_seconds" integer DEFAULT 900 NOT NULL,
	"channel_ids_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_api_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"created_by_user_id" text,
	"name" text NOT NULL,
	"key_prefix" text NOT NULL,
	"key_hash" text NOT NULL,
	"scopes_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"last_used_at" timestamp,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_branding_profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"display_name" text NOT NULL,
	"custom_domain" text,
	"custom_domain_status" text DEFAULT 'none' NOT NULL,
	"logo_light_r2_key" text,
	"logo_dark_r2_key" text,
	"favicon_r2_key" text,
	"support_url" text,
	"privacy_url" text,
	"terms_url" text,
	"hide_powered_by" boolean DEFAULT false NOT NULL,
	"theme_json" jsonb DEFAULT '{"accentColor":"#0d9488","surfaceColor":"#ffffff","textColor":"#111827","borderRadius":"8px","colorScheme":"auto"}'::jsonb NOT NULL,
	"copy_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"byo_github_app_id" text,
	"byo_github_slug" text,
	"byo_github_client_id" text,
	"byo_github_secrets_ciphertext" text,
	"byo_github_secrets_iv" text,
	"byo_ombud_client_id" text,
	"byo_ombud_secret_ciphertext" text,
	"byo_ombud_secret_iv" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_connect_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"branding_id" text,
	"end_user_id" text NOT NULL,
	"providers_json" jsonb DEFAULT '["github","ombud"]'::jsonb NOT NULL,
	"permissions" text DEFAULT 'read' NOT NULL,
	"allowed_push_ref_prefix" text,
	"clone_config_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"return_url" text,
	"webhook_url" text,
	"embed_token_hash" text NOT NULL,
	"pkce_verifier_ciphertext" text,
	"pkce_verifier_iv" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_git_connections" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"end_user_id" text NOT NULL,
	"provider" text NOT NULL,
	"branding_id" text,
	"external_account_login" text NOT NULL,
	"github_installation_id" text,
	"tokens_ciphertext" text NOT NULL,
	"tokens_iv" text NOT NULL,
	"scopes_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_llm_usage_ledger" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"run_id" text,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"pricing_version" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cached_input_tokens" integer DEFAULT 0 NOT NULL,
	"cache_creation_tokens" integer DEFAULT 0 NOT NULL,
	"reasoning_tokens" integer DEFAULT 0 NOT NULL,
	"cost_micro_usd" bigint DEFAULT 0 NOT NULL,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"status_code" integer DEFAULT 200 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_memories" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"scope" text NOT NULL,
	"agent_id" text,
	"end_user_id" text,
	"namespace" text DEFAULT 'default' NOT NULL,
	"key" text,
	"content" text NOT NULL,
	"tags_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"origin" text DEFAULT 'customer' NOT NULL,
	"search_tsv" "tsvector",
	"embedding_json" jsonb,
	"expires_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_org_secrets" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_provider_keys" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"key_hint" text NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_runners" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"token_prefix" text NOT NULL,
	"token_hash" text NOT NULL,
	"version" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_seen_at" timestamp,
	"capacity_json" jsonb,
	"revoked_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_stripe_integrations" (
	"org_id" text PRIMARY KEY NOT NULL,
	"key_hint" text NOT NULL,
	"mode" text DEFAULT 'test' NOT NULL,
	"delivery_mode" text DEFAULT 'v1_events' NOT NULL,
	"api_key_ciphertext" text NOT NULL,
	"api_key_iv" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_verified_at" timestamp,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_stripe_meter_outbox" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" text,
	"rule_id" text,
	"identifier" text NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"event_name" text NOT NULL,
	"value" bigint NOT NULL,
	"payload_json" jsonb NOT NULL,
	"event_timestamp" timestamp NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"delivered_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_stripe_meter_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"metric" text NOT NULL,
	"stripe_meter_id" text,
	"event_name" text NOT NULL,
	"customer_payload_key" text DEFAULT 'stripe_customer_id' NOT NULL,
	"value_payload_key" text DEFAULT 'value' NOT NULL,
	"unit_divisor" integer DEFAULT 1 NOT NULL,
	"markup_bps" integer DEFAULT 10000 NOT NULL,
	"dimensions_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_tool_call_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"org_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"run_id" text,
	"tool_name" text NOT NULL,
	"tool_kind" text NOT NULL,
	"status" text NOT NULL,
	"http_status" integer,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wakebox_workspace_checkpoints" (
	"id" text PRIMARY KEY NOT NULL,
	"agent_id" text NOT NULL,
	"r2_workspace_key" text NOT NULL,
	"r2_db_key" text NOT NULL,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"trigger" text NOT NULL,
	"sha256" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "wakebox_agent_repo_bindings" ADD CONSTRAINT "wakebox_agent_repo_bindings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agent_repo_bindings" ADD CONSTRAINT "wakebox_agent_repo_bindings_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agent_repo_bindings" ADD CONSTRAINT "wakebox_agent_repo_bindings_connection_id_wakebox_git_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."wakebox_git_connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agent_runs" ADD CONSTRAINT "wakebox_agent_runs_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agent_runs" ADD CONSTRAINT "wakebox_agent_runs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agent_runs" ADD CONSTRAINT "wakebox_agent_runs_schedule_id_wakebox_agent_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."wakebox_agent_schedules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agent_schedules" ADD CONSTRAINT "wakebox_agent_schedules_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agent_secrets" ADD CONSTRAINT "wakebox_agent_secrets_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agent_secrets" ADD CONSTRAINT "wakebox_agent_secrets_secret_ref_id_wakebox_org_secrets_id_fk" FOREIGN KEY ("secret_ref_id") REFERENCES "public"."wakebox_org_secrets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agent_tools" ADD CONSTRAINT "wakebox_agent_tools_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agents" ADD CONSTRAINT "wakebox_agents_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agents" ADD CONSTRAINT "wakebox_agents_runner_id_wakebox_runners_id_fk" FOREIGN KEY ("runner_id") REFERENCES "public"."wakebox_runners"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_agents" ADD CONSTRAINT "wakebox_agents_provider_key_id_wakebox_provider_keys_id_fk" FOREIGN KEY ("provider_key_id") REFERENCES "public"."wakebox_provider_keys"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_alert_channels" ADD CONSTRAINT "wakebox_alert_channels_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_alert_events" ADD CONSTRAINT "wakebox_alert_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_alert_events" ADD CONSTRAINT "wakebox_alert_events_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_alert_events" ADD CONSTRAINT "wakebox_alert_events_rule_id_wakebox_alert_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."wakebox_alert_rules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_alert_rules" ADD CONSTRAINT "wakebox_alert_rules_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_alert_rules" ADD CONSTRAINT "wakebox_alert_rules_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_api_keys" ADD CONSTRAINT "wakebox_api_keys_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_api_keys" ADD CONSTRAINT "wakebox_api_keys_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_branding_profiles" ADD CONSTRAINT "wakebox_branding_profiles_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_connect_sessions" ADD CONSTRAINT "wakebox_connect_sessions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_connect_sessions" ADD CONSTRAINT "wakebox_connect_sessions_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_connect_sessions" ADD CONSTRAINT "wakebox_connect_sessions_branding_id_wakebox_branding_profiles_id_fk" FOREIGN KEY ("branding_id") REFERENCES "public"."wakebox_branding_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_git_connections" ADD CONSTRAINT "wakebox_git_connections_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_git_connections" ADD CONSTRAINT "wakebox_git_connections_branding_id_wakebox_branding_profiles_id_fk" FOREIGN KEY ("branding_id") REFERENCES "public"."wakebox_branding_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_llm_usage_ledger" ADD CONSTRAINT "wakebox_llm_usage_ledger_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_llm_usage_ledger" ADD CONSTRAINT "wakebox_llm_usage_ledger_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_llm_usage_ledger" ADD CONSTRAINT "wakebox_llm_usage_ledger_run_id_wakebox_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."wakebox_agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_memories" ADD CONSTRAINT "wakebox_memories_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_memories" ADD CONSTRAINT "wakebox_memories_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_org_secrets" ADD CONSTRAINT "wakebox_org_secrets_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_provider_keys" ADD CONSTRAINT "wakebox_provider_keys_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_runners" ADD CONSTRAINT "wakebox_runners_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_stripe_integrations" ADD CONSTRAINT "wakebox_stripe_integrations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_stripe_meter_outbox" ADD CONSTRAINT "wakebox_stripe_meter_outbox_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_stripe_meter_outbox" ADD CONSTRAINT "wakebox_stripe_meter_outbox_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_stripe_meter_outbox" ADD CONSTRAINT "wakebox_stripe_meter_outbox_rule_id_wakebox_stripe_meter_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."wakebox_stripe_meter_rules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_stripe_meter_rules" ADD CONSTRAINT "wakebox_stripe_meter_rules_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_tool_call_logs" ADD CONSTRAINT "wakebox_tool_call_logs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_tool_call_logs" ADD CONSTRAINT "wakebox_tool_call_logs_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_tool_call_logs" ADD CONSTRAINT "wakebox_tool_call_logs_run_id_wakebox_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."wakebox_agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wakebox_workspace_checkpoints" ADD CONSTRAINT "wakebox_workspace_checkpoints_agent_id_wakebox_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."wakebox_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wakebox_agent_repo_bindings_agent_idx" ON "wakebox_agent_repo_bindings" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "wakebox_agent_repo_bindings_conn_idx" ON "wakebox_agent_repo_bindings" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "wakebox_agent_runs_agent_created_idx" ON "wakebox_agent_runs" USING btree ("agent_id","created_at");--> statement-breakpoint
CREATE INDEX "wakebox_agent_runs_org_created_idx" ON "wakebox_agent_runs" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "wakebox_agent_schedules_agent_idx" ON "wakebox_agent_schedules" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "wakebox_agent_schedules_next_run_idx" ON "wakebox_agent_schedules" USING btree ("agent_id","next_run_at");--> statement-breakpoint
CREATE UNIQUE INDEX "wakebox_agent_secrets_agent_name_uidx" ON "wakebox_agent_secrets" USING btree ("agent_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "wakebox_agent_tools_agent_name_uidx" ON "wakebox_agent_tools" USING btree ("agent_id","name");--> statement-breakpoint
CREATE INDEX "wakebox_agents_org_idx" ON "wakebox_agents" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "wakebox_agents_org_active_idx" ON "wakebox_agents" USING btree ("org_id","created_at") WHERE "wakebox_agents"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX "wakebox_alert_channels_org_idx" ON "wakebox_alert_channels" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "wakebox_alert_events_org_created_idx" ON "wakebox_alert_events" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "wakebox_alert_events_agent_rule_idx" ON "wakebox_alert_events" USING btree ("agent_id","rule_id","state");--> statement-breakpoint
CREATE INDEX "wakebox_alert_rules_org_idx" ON "wakebox_alert_rules" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "wakebox_alert_rules_agent_idx" ON "wakebox_alert_rules" USING btree ("agent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wakebox_api_keys_hash_uidx" ON "wakebox_api_keys" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX "wakebox_api_keys_org_idx" ON "wakebox_api_keys" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "wakebox_branding_profiles_org_idx" ON "wakebox_branding_profiles" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wakebox_branding_profiles_domain_uidx" ON "wakebox_branding_profiles" USING btree ("custom_domain") WHERE "wakebox_branding_profiles"."custom_domain" is not null;--> statement-breakpoint
CREATE INDEX "wakebox_connect_sessions_org_idx" ON "wakebox_connect_sessions" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "wakebox_connect_sessions_agent_idx" ON "wakebox_connect_sessions" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "wakebox_git_connections_org_user_idx" ON "wakebox_git_connections" USING btree ("org_id","end_user_id");--> statement-breakpoint
CREATE INDEX "wakebox_llm_usage_agent_created_idx" ON "wakebox_llm_usage_ledger" USING btree ("agent_id","created_at");--> statement-breakpoint
CREATE INDEX "wakebox_llm_usage_org_created_idx" ON "wakebox_llm_usage_ledger" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "wakebox_memories_org_scope_idx" ON "wakebox_memories" USING btree ("org_id","scope");--> statement-breakpoint
CREATE INDEX "wakebox_memories_agent_idx" ON "wakebox_memories" USING btree ("agent_id","pinned");--> statement-breakpoint
CREATE INDEX "wakebox_memories_end_user_idx" ON "wakebox_memories" USING btree ("org_id","end_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wakebox_memories_scope_key_uidx" ON "wakebox_memories" USING btree ("org_id","scope","agent_id","end_user_id","namespace","key") WHERE "wakebox_memories"."key" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "wakebox_org_secrets_org_name_uidx" ON "wakebox_org_secrets" USING btree ("org_id","name");--> statement-breakpoint
CREATE INDEX "wakebox_provider_keys_org_provider_idx" ON "wakebox_provider_keys" USING btree ("org_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX "wakebox_runners_token_hash_uidx" ON "wakebox_runners" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "wakebox_runners_org_idx" ON "wakebox_runners" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wakebox_stripe_meter_outbox_ident_uidx" ON "wakebox_stripe_meter_outbox" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "wakebox_stripe_meter_outbox_org_status_idx" ON "wakebox_stripe_meter_outbox" USING btree ("org_id","status","created_at");--> statement-breakpoint
CREATE INDEX "wakebox_stripe_meter_rules_org_idx" ON "wakebox_stripe_meter_rules" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "wakebox_tool_call_logs_agent_idx" ON "wakebox_tool_call_logs" USING btree ("agent_id","created_at");--> statement-breakpoint
CREATE INDEX "wakebox_workspace_checkpoints_agent_idx" ON "wakebox_workspace_checkpoints" USING btree ("agent_id","created_at");