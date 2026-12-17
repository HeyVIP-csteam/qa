-- Mistake notifications: a confirmed finding is posted to the Telegram group (and brand topic) of its currency and
-- team type, and written to that team's Google Sheet. Severity changes and screenshot links edit the same message
-- and row; a later rejection marks the message WITHDRAWN and removes the row. Everything is set in Notifications.

-- Bot token, Google service-account key (both encrypted), message template, on/off.
CREATE TABLE notify_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One destination per currency and team type (INR Internal, INR Outsource, PKR Internal, PKR Outsource).
CREATE TABLE notify_targets (
  id            TEXT PRIMARY KEY,                 -- e.g. "INR:internal"
  workspace     TEXT NOT NULL,
  team_type     TEXT NOT NULL CHECK (team_type IN ('internal', 'outsource')),
  tg_chat_id    TEXT,
  sheet_id      TEXT,
  sheet_enabled INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (workspace, team_type)
);

-- Telegram topic (message_thread_id) of each brand inside a target's group.
CREATE TABLE notify_topics (
  target_id   TEXT NOT NULL REFERENCES notify_targets(id) ON DELETE CASCADE,
  brand       TEXT NOT NULL,
  thread_id   TEXT NOT NULL,
  PRIMARY KEY (target_id, brand)
);

-- Sheet "Subject" of each SOP rule (the Sheet's own dropdown list).
CREATE TABLE rule_subjects (
  rule_code   TEXT PRIMARY KEY,
  subject     TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Screenshot link the reviewer adds when confirming (or later).
CREATE TABLE finding_screenshots (
  finding_id  TEXT PRIMARY KEY,
  url         TEXT NOT NULL,
  set_by      TEXT REFERENCES users(id) ON DELETE SET NULL,
  set_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Where a finding was posted, so it can be edited or withdrawn.
CREATE TABLE finding_posts (
  finding_id     TEXT PRIMARY KEY,
  session_id     TEXT,
  target_id      TEXT,
  state          TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'posted', 'withdrawn', 'skipped', 'failed')),
  tg_chat_id     TEXT,
  tg_thread_id   TEXT,
  tg_message_id  TEXT,
  sheet_id       TEXT,
  sheet_tab      TEXT,
  sheet_row      INTEGER,
  note           TEXT,                            -- why skipped / last error
  attempts       INTEGER NOT NULL DEFAULT 0,
  next_at        INTEGER NOT NULL DEFAULT 0,      -- ms; work waiting when > 0
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_finding_posts_next ON finding_posts (next_at) WHERE next_at > 0;
CREATE INDEX idx_finding_posts_updated ON finding_posts (updated_at);

INSERT OR IGNORE INTO notify_targets (id, workspace, team_type, sheet_enabled) VALUES
  ('INR:internal', 'INR', 'internal', 1), ('INR:outsource', 'INR', 'outsource', 0),
  ('PKR:internal', 'PKR', 'internal', 1), ('PKR:outsource', 'PKR', 'outsource', 0);
