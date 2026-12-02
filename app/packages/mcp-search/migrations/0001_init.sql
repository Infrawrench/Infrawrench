-- MCP Search: everything known about every MCP server MCPNow has told us
-- about, plus what our own checks found. Times are unix milliseconds.

-- One row per MCP endpoint URL. `id` is the first 16 hex characters of the
-- SHA-256 of the URL, so it is stable and short enough for AI Search
-- metadata filters (only the first 64 bytes of a string are filterable).
CREATE TABLE servers (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  host TEXT NOT NULL,
  -- The registrable domain: FairRank's unit of "one owner, one vote".
  owner TEXT NOT NULL,
  name TEXT,
  title TEXT,
  description TEXT,
  version TEXT,
  instructions TEXT,
  website_url TEXT,
  documentation_url TEXT,
  privacy_policy_url TEXT,
  terms_of_service_url TEXT,
  support_url TEXT,
  icon_url TEXT,
  -- What MCPNow last saw: ok | auth_required | unreachable | removed | unknown.
  status TEXT NOT NULL DEFAULT 'unknown',
  transport TEXT,
  era TEXT,
  protocol_version TEXT,
  auth_required INTEGER NOT NULL DEFAULT 0,
  tool_count INTEGER NOT NULL DEFAULT 0,
  prompt_count INTEGER NOT NULL DEFAULT 0,
  resource_count INTEGER NOT NULL DEFAULT 0,
  -- MCPNow trims results over ~400 KB (schemas first, then lists).
  truncated INTEGER NOT NULL DEFAULT 0,
  has_card INTEGER NOT NULL DEFAULT 0,
  card_same_origin INTEGER NOT NULL DEFAULT 0,
  first_seen_at INTEGER NOT NULL,
  -- When MCPNow last probed it, and the newest event seq applied to it.
  probed_at INTEGER,
  last_seq INTEGER NOT NULL DEFAULT 0,
  -- When we last read its state from MCPNow's /server.
  refreshed_at INTEGER NOT NULL DEFAULT 0,
  -- Our own liveness checks.
  checked_at INTEGER,
  next_check_at INTEGER NOT NULL DEFAULT 0,
  check_failures INTEGER NOT NULL DEFAULT 0,
  check_status TEXT,
  latency_ms INTEGER,
  -- Exponentially weighted share of checks that found it up (0..1).
  uptime REAL,
  -- When we last asked MCPNow to re-probe it (it ignores repeats for 600 s).
  resubmitted_at INTEGER NOT NULL DEFAULT 0,
  -- FairRank's two halves (0..1) and their blend.
  authority REAL NOT NULL DEFAULT 0,
  quality REAL NOT NULL DEFAULT 0,
  -- Lower-cased text for the D1 fallback search.
  search_text TEXT NOT NULL DEFAULT '',
  -- Above 0 when its AI Search documents need rewriting; every write adds
  -- one, so a sync only clears what it saw.
  index_dirty INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX servers_owner ON servers (owner);
CREATE INDEX servers_host ON servers (host);
CREATE INDEX servers_first_seen ON servers (first_seen_at);
CREATE INDEX servers_next_check ON servers (next_check_at);
CREATE INDEX servers_refreshed ON servers (refreshed_at);
CREATE INDEX servers_dirty ON servers (index_dirty);

CREATE TABLE tools (
  server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  title TEXT,
  description TEXT,
  read_only INTEGER,
  destructive INTEGER,
  position INTEGER NOT NULL,
  PRIMARY KEY (server_id, name)
);
CREATE INDEX tools_name ON tools (name COLLATE NOCASE);

-- One row per property of a tool's inputSchema, nested ones by dotted path.
CREATE TABLE params (
  server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
  tool TEXT NOT NULL,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT,
  required INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  position INTEGER NOT NULL,
  PRIMARY KEY (server_id, tool, path)
);
CREATE INDEX params_name ON params (name COLLATE NOCASE);

CREATE TABLE prompts (
  server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  PRIMARY KEY (server_id, name)
);

CREATE TABLE resources (
  server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
  uri TEXT NOT NULL,
  name TEXT,
  description TEXT,
  mime_type TEXT,
  template INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (server_id, uri)
);

-- FairRank's raw material: the owners (registrable domains) a server's own
-- card, provider details, instructions and tool descriptions name, other
-- than its own. The rank run turns these into owner-to-owner votes.
CREATE TABLE mentions (
  server_id TEXT NOT NULL REFERENCES servers (id) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  PRIMARY KEY (server_id, owner)
);

-- The AI Search items each server owns, so changed ones are rewritten and
-- vanished ones deleted.
CREATE TABLE index_items (
  key TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  item_id TEXT,
  hash TEXT NOT NULL
);
CREATE INDEX index_items_server ON index_items (server_id);

-- Verified MCPNow webhook deliveries, deduplicated on the event id
-- (delivery is at least once), applied by the next drain.
CREATE TABLE inbox (
  id TEXT PRIMARY KEY,
  seq INTEGER,
  type TEXT NOT NULL,
  body TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  applied_at INTEGER
);
CREATE INDEX inbox_pending ON inbox (applied_at, seq);

-- Cursors and small counters: the /events cursor, the /servers walk, the
-- registration check and the rank run.
CREATE TABLE state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
