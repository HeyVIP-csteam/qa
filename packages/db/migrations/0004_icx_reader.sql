-- ICX reader: the QA system signs in to ICX Genie with its own account and reads finished chats
-- (same endpoints the ICX web app uses). Replaces the push API of 0003, which is no longer used.

DROP TABLE IF EXISTS api_keys;
DROP TABLE IF EXISTS ingest_daily;
DROP INDEX IF EXISTS idx_ingest_errors_time;
DROP TABLE IF EXISTS ingest_errors;

-- Where a chat came from inside ICX (shown in Chat Monitoring and usable as report filters).
ALTER TABLE chat_sessions ADD COLUMN workspace TEXT;   -- e.g. INR, PKR
ALTER TABLE chat_sessions ADD COLUMN brand TEXT;       -- bot name of the chat
ALTER TABLE chat_sessions ADD COLUMN channel TEXT;     -- telegram, whatsapp, facebook, ...

-- Small key/value store: encrypted Genie credentials and token, trigger-key hash, run lock.
CREATE TABLE icx_state (
  key              TEXT PRIMARY KEY,
  value            TEXT NOT NULL,
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) WITHOUT ROWID;

-- Discovery cursor per workspace. The session list is read newest-first, one page per run.
CREATE TABLE icx_workspace_state (
  workspace_id     TEXT PRIMARY KEY,
  high_water_ms    INTEGER,          -- newest last-message time fully scanned
  scan_top_ms      INTEGER,          -- newest time seen in the scan in progress
  scan_offset      INTEGER NOT NULL DEFAULT 0,
  last_list_at     TEXT,
  last_ok_at       TEXT,
  last_error       TEXT,
  last_error_at    TEXT
) WITHOUT ROWID;

-- Chats found in ICX and waiting to be read (one row per ICX session).
CREATE TABLE icx_queue (
  session_id       TEXT PRIMARY KEY,
  workspace_key    TEXT NOT NULL,
  activity_ms      INTEGER NOT NULL,
  meta_json        TEXT NOT NULL,    -- customer id, assignee, bot, channel, status, start time
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','failed')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_try_ms      INTEGER NOT NULL DEFAULT 0,
  last_error       TEXT,
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) WITHOUT ROWID;
CREATE INDEX idx_icx_queue_pending ON icx_queue (status, next_try_ms);

-- ICX user id -> display name (agent names), learned from chats and /users/{id}.
CREATE TABLE icx_users (
  user_id          TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) WITHOUT ROWID;

-- One row per day (one write per run), not one per run.
CREATE TABLE icx_sync_daily (
  date             TEXT PRIMARY KEY,
  runs             INTEGER NOT NULL DEFAULT 0,
  listed           INTEGER NOT NULL DEFAULT 0,
  queued           INTEGER NOT NULL DEFAULT 0,
  stored           INTEGER NOT NULL DEFAULT 0,
  duplicates       INTEGER NOT NULL DEFAULT 0,
  conflicts        INTEGER NOT NULL DEFAULT 0,
  failed           INTEGER NOT NULL DEFAULT 0,
  icx_requests     INTEGER NOT NULL DEFAULT 0,
  last_run_at      TEXT
) WITHOUT ROWID;

-- Problems while reading, kept 30 days.
CREATE TABLE icx_errors (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id       TEXT,
  workspace_key    TEXT,
  kind             TEXT NOT NULL,   -- login, list, history, conflict, invalid, config
  reason           TEXT NOT NULL,
  at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_icx_errors_time ON icx_errors (at);

INSERT OR IGNORE INTO app_settings (key, value_json) VALUES ('icx_reader', '{"enabled":false,"workspaces":[{"key":"INR","id":"d27fa953-9e8e-4957-a6be-930405ab80cf","enabled":true},{"key":"PKR","id":"cd812f84-7279-4bb9-9d91-a47acf69f263","enabled":true}],"statuses":["CLOSED"],"backfillHours":24,"overlapHours":12,"sessionsPerRun":4}');
