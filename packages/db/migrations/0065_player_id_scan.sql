-- Player ID = DI User ID: corrected for all chats of the last 31 days from the ICX chat list (cheap: one request
-- per 100 chats, no chat is read again). The slow full re-read for player IDs is stopped.
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('player_id_scan', '{}');
DELETE FROM icx_state WHERE key = 'reread_missing_usernames';
