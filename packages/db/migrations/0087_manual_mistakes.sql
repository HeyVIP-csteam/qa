-- Mistakes added by a reviewer that no SOP rule finds (Wrong Information, Angry With Player …).
-- Each is a qa_findings row (rule_code MANUAL-<SUBJECT>, sop_defined 0, category other) confirmed at once by the
-- person who added it, so it goes to Telegram and the Google Sheet like any confirmed mistake.
-- The review makes it permanent: a chat with reviewed findings is never checked or replaced again.
CREATE TABLE manual_findings (
  finding_id  TEXT PRIMARY KEY REFERENCES qa_findings(id) ON DELETE CASCADE,
  subject     TEXT NOT NULL,
  created_by  TEXT NOT NULL REFERENCES users(id),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- The mistake list (the Sheet's Subject drop-down), editable in Notifications.
INSERT OR IGNORE INTO notify_settings (key, value, updated_at)
VALUES ('subjects', '["No Reply","No Follow SOP","Late Reply","Wrong Information","Angry With Player","No solution","No explanation","Warning letter","Verbal warning"]', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
