-- Every stored ICX chat is read once more about two hours after it was stored (see queueSettleRereads):
-- ICX sometimes adds messages to a chat after it was listed as closed. Starts with the chats of the last 7 days.
CREATE INDEX IF NOT EXISTS idx_chat_sessions_source_created ON chat_sessions (source, created_at);
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('settle_cursor', strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days'));
