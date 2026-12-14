-- The players' earlier chats are found in their whole history (asked without a chat id); the scan starts again.
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('earlier_chats_scan', '{}');
