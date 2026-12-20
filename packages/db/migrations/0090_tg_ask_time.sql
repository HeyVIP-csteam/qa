-- When the bot asked for a withdrawal reason (ms): an unanswered question is removed after 30 minutes,
-- which also clears Telegram's "reply to" bar.
ALTER TABLE finding_posts ADD COLUMN ask_at INTEGER;
