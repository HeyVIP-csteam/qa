-- Earlier chats of players: looked for over every day the reading check counts (from the first day read, up to
-- 31 days), with deeper history. The scan and the automatic missing-chat search start again now.
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('earlier_chats_scan', '{}');
DELETE FROM icx_state WHERE key = 'auto_backfill_at';
