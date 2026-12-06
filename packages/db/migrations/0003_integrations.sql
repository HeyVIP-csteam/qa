-- Chat ingestion API: the ICX customer-service system pushes finished conversations to /api/ingest/chats.

CREATE TABLE api_keys (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  key_prefix       TEXT NOT NULL,                 -- first characters, shown in the UI to identify the key
  key_hash         TEXT NOT NULL UNIQUE,          -- SHA-256 of the full key; the key itself is shown once and never stored
  source           TEXT NOT NULL DEFAULT 'icx',   -- stored on chat_sessions.source (duplicate detection is per source)
  created_by       TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used_at     TEXT,
  revoked_at       TEXT,
  revoked_by       TEXT REFERENCES users(id) ON DELETE SET NULL
);

-- One row per day and key (one write per request), instead of one row per request.
CREATE TABLE ingest_daily (
  date             TEXT NOT NULL,
  api_key_id       TEXT NOT NULL,
  requests         INTEGER NOT NULL DEFAULT 0,
  received         INTEGER NOT NULL DEFAULT 0,
  inserted         INTEGER NOT NULL DEFAULT 0,
  duplicates       INTEGER NOT NULL DEFAULT 0,
  conflicts        INTEGER NOT NULL DEFAULT 0,
  invalid          INTEGER NOT NULL DEFAULT 0,
  quota_refusals   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (date, api_key_id)
) WITHOUT ROWID;

-- Rejected or conflicting conversations, kept 30 days for troubleshooting.
CREATE TABLE ingest_errors (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  api_key_id       TEXT,
  chat_id          TEXT,
  kind             TEXT NOT NULL CHECK (kind IN ('invalid', 'conflict')),
  reason           TEXT NOT NULL,
  received_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_ingest_errors_time ON ingest_errors (received_at);

INSERT INTO role_permissions (role, permission) VALUES
  ('super_admin', 'integrations.manage'),
  ('admin', 'integrations.manage');
