-- All times are UTC milliseconds as measured by the Worker. Each opaque cookie
-- and single-use link is stored only as a SHA-256 digest.
CREATE TABLE signins (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX expiring_signins ON signins(expires_at);

CREATE TABLE visits (
  id TEXT PRIMARY KEY,
  accepted_at INTEGER,
  participant TEXT,
  email TEXT,
  expires_at INTEGER NOT NULL,
  receipt TEXT
) STRICT;

CREATE INDEX participant_visits ON visits(participant);

CREATE TABLE links (
  id TEXT PRIMARY KEY,
  visit TEXT NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  product TEXT NOT NULL CHECK(product IN ('infrawrench','ombud')),
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX expiring_links ON links(expires_at);
CREATE INDEX visit_links ON links(visit,product);

CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  visit TEXT NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  product TEXT NOT NULL CHECK(product IN ('infrawrench','ombud','desktop')),
  last_seen INTEGER,
  detached INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX visit_devices ON devices(visit);

-- All clients advance the same cursor, even on different devices.
CREATE TABLE progress (
  participant TEXT PRIMARY KEY,
  last_ms INTEGER NOT NULL,
  active_ms INTEGER NOT NULL DEFAULT 0 CHECK(active_ms BETWEEN 0 AND 1800000),
  infrawrench_ms INTEGER NOT NULL DEFAULT 0,
  ombud_ms INTEGER NOT NULL DEFAULT 0,
  desktop_ms INTEGER NOT NULL DEFAULT 0,
  CHECK(active_ms = infrawrench_ms + ombud_ms + desktop_ms)
) STRICT;

-- Once a person enters, subsequent entries via either route are no-ops.
CREATE TABLE entries (
  participant TEXT PRIMARY KEY,
  receipt TEXT NOT NULL UNIQUE,
  contact TEXT NOT NULL,
  route TEXT NOT NULL CHECK(route IN ('activity','free')),
  accepted_at INTEGER NOT NULL,
  entered_at INTEGER NOT NULL,
  rules_version TEXT NOT NULL
) STRICT;

CREATE TABLE draws (
  id INTEGER PRIMARY KEY CHECK(id=1),
  drawn_at INTEGER NOT NULL,
  pool_hash TEXT NOT NULL,
  pool_size INTEGER NOT NULL CHECK(pool_size>0),
  -- The random order also fixes reserves if a potential winner is ineligible.
  selection TEXT NOT NULL
) STRICT;

-- A short-lived counter per network and action. No raw addresses are stored.
CREATE TABLE limits (
  bucket TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL
) STRICT;
CREATE INDEX expiring_limits ON limits(expires_at);

-- Feedback has no contact, ticket, device or participant identifier.
CREATE TABLE feedback (
  id INTEGER PRIMARY KEY,
  message TEXT NOT NULL CHECK(length(message) BETWEEN 1 AND 1200)
) STRICT;
