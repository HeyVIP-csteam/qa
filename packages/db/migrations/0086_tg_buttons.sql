-- Second check in Telegram: each mistake message has Confirm / Withdraw buttons. A press is recorded (who, when,
-- why), the buttons go away, and only the QA system can change it afterwards. Settings are in Notifications.

ALTER TABLE finding_posts ADD COLUMN tg_state TEXT CHECK (tg_state IN ('waiting', 'confirmed', 'withdrawn'));
ALTER TABLE finding_posts ADD COLUMN tg_by TEXT;              -- name of who pressed
ALTER TABLE finding_posts ADD COLUMN tg_username TEXT;
ALTER TABLE finding_posts ADD COLUMN tg_at INTEGER;           -- ms
ALTER TABLE finding_posts ADD COLUMN tg_reason TEXT;
ALTER TABLE finding_posts ADD COLUMN tg_sent_at INTEGER;      -- ms, when the message with buttons was sent
ALTER TABLE finding_posts ADD COLUMN tg_reminded_at INTEGER;  -- ms
ALTER TABLE finding_posts ADD COLUMN ask_message_id TEXT;     -- "please reply with the reason" message
ALTER TABLE finding_posts ADD COLUMN ask_user_id TEXT;        -- who must give the reason
CREATE INDEX idx_finding_posts_tg_waiting ON finding_posts (tg_state, tg_sent_at) WHERE tg_state = 'waiting';
CREATE INDEX idx_finding_posts_ask ON finding_posts (ask_message_id) WHERE ask_message_id IS NOT NULL;
CREATE INDEX idx_finding_posts_msg ON finding_posts (tg_chat_id, tg_message_id);

-- Every press, in order.
CREATE TABLE tg_actions (
  id          TEXT PRIMARY KEY,
  finding_id  TEXT NOT NULL,
  action      TEXT NOT NULL CHECK (action IN ('confirm', 'withdraw_asked', 'withdraw_cancelled', 'withdraw', 'reminder')),
  by_name     TEXT,
  by_username TEXT,
  by_id       TEXT,
  reason      TEXT,
  at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_tg_actions_finding ON tg_actions (finding_id, at);

-- One Google Sheet per destination and year (2026, 2027 …): rows go to the Sheet of the chat's year.
CREATE TABLE notify_sheets (
  target_id   TEXT NOT NULL REFERENCES notify_targets(id) ON DELETE CASCADE,
  year        INTEGER NOT NULL,
  sheet_id    TEXT NOT NULL,
  PRIMARY KEY (target_id, year)
);
INSERT OR IGNORE INTO notify_sheets (target_id, year, sheet_id) SELECT id, 2026, sheet_id FROM notify_targets WHERE sheet_id IS NOT NULL AND sheet_id <> '';

-- Groups and topics the bot has seen (to copy their IDs once the bot receives updates itself).
CREATE TABLE tg_seen (
  chat_id     TEXT NOT NULL,
  thread_id   TEXT NOT NULL DEFAULT '',
  title       TEXT,
  topic       TEXT,
  seen_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (chat_id, thread_id)
);

-- Withdrawals made in Telegram are recorded under this account (it cannot sign in).
INSERT OR IGNORE INTO users (id, email, name, role, status, must_change_pwd) VALUES ('user-telegram', 'telegram@system.invalid', 'Telegram', 'viewer', 'disabled', 0);
