/**
 * SQLite schema for the desktop app: same tables as the web app
 * but without organization_id (single-user, local).
 *
 * Migrations are run at startup in the Electron main process (electron/main.ts).
 */

export const MIGRATIONS: string[] = [
  // v1: initial schema
  `
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    plugin_id TEXT NOT NULL,
    display_name TEXT NOT NULL,
    encrypted_credentials TEXT NOT NULL,
    credentials_iv TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS plugin_installations (
    id TEXT PRIMARY KEY,
    plugin_id TEXT NOT NULL UNIQUE,
    package_name TEXT NOT NULL,
    version TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    installed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS resources (
    id TEXT PRIMARY KEY,
    plugin_id TEXT NOT NULL,
    resource_type_id TEXT NOT NULL,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    external_id TEXT,
    fields_json TEXT NOT NULL DEFAULT '{}',
    outputs_json TEXT NOT NULL DEFAULT '{}',
    parent_resource_id TEXT,
    last_synced_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS resources_plugin_type_idx ON resources(plugin_id, resource_type_id);
  CREATE INDEX IF NOT EXISTS resources_account_idx ON resources(account_id);

  CREATE TABLE IF NOT EXISTS secret_field_states (
    id TEXT PRIMARY KEY,
    resource_id TEXT NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
    field_key TEXT NOT NULL,
    resolution_kind TEXT NOT NULL,
    encrypted_value TEXT,
    value_iv TEXT,
    source_plugin_id TEXT,
    source_resource_type_id TEXT,
    source_resource_id TEXT,
    source_account_id TEXT,
    source_output_key TEXT,
    cached_encrypted_value TEXT,
    cached_value_iv TEXT,
    cached_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(resource_id, field_key)
  );

  CREATE TABLE IF NOT EXISTS associations (
    id TEXT PRIMARY KEY,
    consumer_resource_id TEXT NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
    consumer_field_key TEXT NOT NULL,
    provider_resource_id TEXT NOT NULL REFERENCES resources(id) ON DELETE RESTRICT,
    provider_output_key TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(consumer_resource_id, consumer_field_key)
  );

  CREATE TABLE IF NOT EXISTS dashboards (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS dashboard_pins (
    id TEXT PRIMARY KEY,
    dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
    resource_id TEXT NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
    grid_x INTEGER NOT NULL DEFAULT 0,
    grid_y INTEGER NOT NULL DEFAULT 0,
    grid_w INTEGER NOT NULL DEFAULT 1,
    grid_h INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(dashboard_id, resource_id)
  );
  `,
  // v2: SSH tunnel configs + named SSH key registry

  `
  CREATE TABLE IF NOT EXISTS ssh_tunnel_configs (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
    ssh_host TEXT NOT NULL,
    ssh_port INTEGER NOT NULL DEFAULT 22,
    ssh_user TEXT NOT NULL DEFAULT 'root',
    remote_host TEXT NOT NULL DEFAULT '127.0.0.1',
    remote_port INTEGER NOT NULL,
    encrypted_private_key TEXT NOT NULL,
    private_key_iv TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS ssh_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    encrypted_key TEXT NOT NULL,
    key_iv TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // v3: Cloud sync state + sync columns for bidirectional sync

  `
  CREATE TABLE IF NOT EXISTS cloud_sync_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  ALTER TABLE accounts ADD COLUMN cloud_id TEXT;
  ALTER TABLE accounts ADD COLUMN sync_version INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE accounts ADD COLUMN deleted_at TEXT;

  ALTER TABLE resources ADD COLUMN cloud_id TEXT;
  ALTER TABLE resources ADD COLUMN sync_version INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE resources ADD COLUMN deleted_at TEXT;

  ALTER TABLE associations ADD COLUMN cloud_id TEXT;
  ALTER TABLE associations ADD COLUMN sync_version INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE associations ADD COLUMN deleted_at TEXT;

  ALTER TABLE dashboards ADD COLUMN cloud_id TEXT;
  ALTER TABLE dashboards ADD COLUMN sync_version INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE dashboards ADD COLUMN deleted_at TEXT;

  ALTER TABLE dashboard_pins ADD COLUMN cloud_id TEXT;
  ALTER TABLE dashboard_pins ADD COLUMN sync_version INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE dashboard_pins ADD COLUMN deleted_at TEXT;
  `,
  // v4: metric pings (desktop-only native notifications when a metric leaves a range)

  `
  CREATE TABLE IF NOT EXISTS metric_pings (
    id TEXT PRIMARY KEY,
    resource_id TEXT NOT NULL,
    account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    plugin_id TEXT NOT NULL,
    resource_type_id TEXT NOT NULL,
    resource_display_name TEXT NOT NULL,
    metric_label TEXT NOT NULL,
    min_value REAL,
    max_value REAL,
    last_alert_at TEXT,
    last_alert_state TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(resource_id, metric_label)
  );
  `,
  // v5: SSH host-key pins (TOFU). One row per (host, port); we reject the
  // connection if the fingerprint we see at connect time does not match.

  `
  CREATE TABLE IF NOT EXISTS ssh_host_keys (
    id TEXT PRIMARY KEY,
    host TEXT NOT NULL,
    port INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(host, port)
  );
  `,
];

// Workflows: TypeScript automations run in a V8/WASM isolate.
const WORKFLOWS_MIGRATION = `
CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  source TEXT NOT NULL DEFAULT '',
  trigger TEXT NOT NULL DEFAULT '{"kind":"manual"}',
  metric_defs TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT,
  last_run_at TEXT,
  cloud_id TEXT,
  sync_version INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  trigger_source TEXT NOT NULL DEFAULT 'manual',
  logs TEXT NOT NULL DEFAULT '[]',
  output TEXT,
  error TEXT,
  started_at TEXT,
  finished_at TEXT,
  duration_ms INTEGER,
  cloud_id TEXT,
  sync_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS workflow_metrics (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'number',
  unit TEXT,
  value TEXT,
  cloud_id TEXT,
  sync_version INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS workflow_runs_workflow_idx ON workflow_runs(workflow_id);
CREATE UNIQUE INDEX IF NOT EXISTS workflow_metrics_workflow_key_idx ON workflow_metrics(workflow_id, key);
`;

MIGRATIONS.push(WORKFLOWS_MIGRATION);

// Pins a workflow onto a dashboard so its metrics show as a card. Mirrors the
// resource `dashboard_pins` table (incl. cloud-sync columns) but references a
// workflow instead of a resource.
const DASHBOARD_WORKFLOW_PINS_MIGRATION = `
CREATE TABLE IF NOT EXISTS dashboard_workflow_pins (
  id TEXT PRIMARY KEY,
  dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  grid_x INTEGER NOT NULL DEFAULT 0,
  cloud_id TEXT,
  sync_version INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(dashboard_id, workflow_id)
);
CREATE INDEX IF NOT EXISTS dashboard_workflow_pins_dashboard_idx ON dashboard_workflow_pins(dashboard_id);
`;

MIGRATIONS.push(DASHBOARD_WORKFLOW_PINS_MIGRATION);

// Cooldown state for `infra.page(...)`, one row per (workflow, page key). A
// monitoring cron finds the same problem every tick, so a repeat page under the
// same key is suppressed until its cooldown elapses. Mirrors the cloud's
// `workflow_pages` table; desktop pages are delivered as OS notifications and
// never leave the machine, so there is no cloud-sync column here.
const WORKFLOW_PAGES_MIGRATION = `
CREATE TABLE IF NOT EXISTS workflow_pages (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  last_paged_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(workflow_id, key)
);
`;

MIGRATIONS.push(WORKFLOW_PAGES_MIGRATION);

// Reusable local workflow secrets. Values are AES-GCM encrypted by Electron
// main with the workspace master key; the renderer only receives metadata.
const WORKFLOW_SECRETS_MIGRATION = `
ALTER TABLE workflows ADD COLUMN assigned_secret_ids TEXT NOT NULL DEFAULT '[]';
CREATE TABLE IF NOT EXISTS workflow_secrets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  encrypted_value TEXT,
  value_iv TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

MIGRATIONS.push(WORKFLOW_SECRETS_MIGRATION);

const AGENTS_MIGRATION = `
CREATE TABLE IF NOT EXISTS agent_settings (
  id TEXT PRIMARY KEY DEFAULT 'default',
  account_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  resource_type_id TEXT NOT NULL,
  tool TEXT NOT NULL DEFAULT 'codex',
  fields_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS agent_sessions (
  id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  project_name TEXT NOT NULL,
  workspace_name TEXT,
  account_id TEXT NOT NULL,
  plugin_id TEXT NOT NULL,
  resource_type_id TEXT NOT NULL,
  tool TEXT NOT NULL DEFAULT 'codex',
  branch_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  vm_resource_id TEXT,
  logs_json TEXT NOT NULL DEFAULT '[]',
  setup_plan_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS agent_sessions_status_idx ON agent_sessions(status);
`;

MIGRATIONS.push(AGENTS_MIGRATION);

const AGENT_WORKSPACE_NAME_MIGRATION = `
ALTER TABLE agent_sessions ADD COLUMN workspace_name TEXT;
UPDATE agent_sessions
SET workspace_name = project_name
WHERE workspace_name IS NULL OR workspace_name = '';
`;

MIGRATIONS.push(AGENT_WORKSPACE_NAME_MIGRATION);

const AGENT_SETUP_PLAN_MIGRATION = `
ALTER TABLE agent_sessions ADD COLUMN setup_plan_json TEXT NOT NULL DEFAULT '{}';
`;

MIGRATIONS.push(AGENT_SETUP_PLAN_MIGRATION);

// Env vars delivered to the agent VM (static + templated from created
// resources) and the resources .infrawrench/agent.json asked us to create
// for this session, so Delete can clean them up.
const AGENT_REPO_CONFIG_MIGRATION = `
ALTER TABLE agent_sessions ADD COLUMN setup_env_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE agent_sessions ADD COLUMN created_resources_json TEXT NOT NULL DEFAULT '[]';
`;

MIGRATIONS.push(AGENT_REPO_CONFIG_MIGRATION);

// How the session is driven: "terminal" (the tool's CLI attached in an SSH
// tab) or "t3-code" (the T3 Code server drives the same CLI, and is used
// from T3 Code's own client). Orthogonal to `tool`: T3 Code is a control
// surface, not an agent, so a T3 Code session still installs codex or claude.
const AGENT_SURFACE_MIGRATION = `
ALTER TABLE agent_sessions ADD COLUMN surface TEXT NOT NULL DEFAULT 'terminal';
ALTER TABLE agent_settings ADD COLUMN surface TEXT NOT NULL DEFAULT 'terminal';
`;

MIGRATIONS.push(AGENT_SURFACE_MIGRATION);

// Accepted posture findings: "yes, that disk is unencrypted on purpose".
// Keyed by (resource, rule) like the cloud's `posture_dismissals`, because a
// finding is recomputed from stored fields on every read and has no row of
// its own. No `dismissed_by` column: the local workspace is single-user, so
// the author is always the person reading it. No sync_version either: this
// is a local decision about a local workspace, and the cloud's own dismissals
// live in its table.
const POSTURE_DISMISSALS_MIGRATION = `
CREATE TABLE IF NOT EXISTS posture_dismissals (
  id TEXT PRIMARY KEY,
  resource_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(resource_id, rule_id)
);
`;

MIGRATIONS.push(POSTURE_DISMISSALS_MIGRATION);

// Services installed on the agent VM over SSH after setup (accounts of
// `sshInstall` plugins, e.g. Tailscale), what each install reported (with
// its plugin-owned `ref`, so Delete can undo it), and how a T3 Code server is
// reached: "t3-connect" (T3's relay) or "tailscale" (Tailscale Serve).
// Mirrors the cloud's 0122_agent_service_accounts.
const AGENT_SERVICE_ACCOUNTS_MIGRATION = `
ALTER TABLE agent_sessions ADD COLUMN service_account_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agent_sessions ADD COLUMN t3_access TEXT NOT NULL DEFAULT 't3-connect';
ALTER TABLE agent_sessions ADD COLUMN service_installs_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agent_settings ADD COLUMN service_account_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agent_settings ADD COLUMN t3_access TEXT NOT NULL DEFAULT 't3-connect';
`;

MIGRATIONS.push(AGENT_SERVICE_ACCOUNTS_MIGRATION);

// Provider OAuth ("Connect with X") state of a local account: NULL for a
// pasted credential, 'connected', or 'reconnect_required' once a refresh was
// rejected (revoked or expired grant). The grant itself lives in the
// encrypted credentials under `__oauth`; this column only exists so the
// sidebar and account page can show the state without decrypting. Mirrors the
// cloud's `accounts.oauth_status`.
const ACCOUNT_OAUTH_STATUS_MIGRATION = `
ALTER TABLE accounts ADD COLUMN oauth_status TEXT;
`;

MIGRATIONS.push(ACCOUNT_OAUTH_STATUS_MIGRATION);

// The T3 Code managed policy (T3 Code's ManagedPolicyDocument, as JSON): on
// the defaults, the policy installed on every T3 Code server these defaults
// create; on a session, the one last installed on its server. NULL means none.
// Mirrors the cloud's 0173_agent_t3_policy.
const AGENT_T3_POLICY_MIGRATION = `
ALTER TABLE agent_settings ADD COLUMN t3_policy_json TEXT;
ALTER TABLE agent_sessions ADD COLUMN t3_policy_json TEXT;
`;

MIGRATIONS.push(AGENT_T3_POLICY_MIGRATION);

// A session whose T3 Code policy is installed but not yet loaded: the rollout
// chose "at the next restart". Mirrors the cloud's
// 0174_agent_t3_policy_restart_pending.
const AGENT_T3_POLICY_RESTART_PENDING_MIGRATION = `
ALTER TABLE agent_sessions ADD COLUMN t3_policy_restart_pending INTEGER NOT NULL DEFAULT 0;
`;

MIGRATIONS.push(AGENT_T3_POLICY_RESTART_PENDING_MIGRATION);

/**
 * Fresh, isolated local agent stores. The initial migration already creates
 * workspace_name and setup_plan_json, which older databases add separately.
 */
export const LOCAL_AGENT_MIGRATIONS = [
  AGENTS_MIGRATION,
  AGENT_REPO_CONFIG_MIGRATION,
  AGENT_SURFACE_MIGRATION,
  AGENT_SERVICE_ACCOUNTS_MIGRATION,
  AGENT_T3_POLICY_MIGRATION,
  AGENT_T3_POLICY_RESTART_PENDING_MIGRATION,
] as const;

// Accepted cryptography assets: "that RSA key is retired in March". Keyed by
// the asset's key (`cryptoAssetKey`, which holds where the asset is and its
// algorithm), like the cloud's `crypto_dismissals`: an asset is recomputed
// from stored fields on every read and has no row of its own. No author and
// no sync_version, for the reasons `posture_dismissals` has neither.
const CRYPTO_DISMISSALS_MIGRATION = `
CREATE TABLE IF NOT EXISTS crypto_dismissals (
  id TEXT PRIMARY KEY,
  asset_key TEXT NOT NULL UNIQUE,
  reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

MIGRATIONS.push(CRYPTO_DISMISSALS_MIGRATION);
