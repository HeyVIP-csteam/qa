-- The player's username (from the chat / workflow form), shown as the title in Chat Monitoring.
-- Chats stored earlier are filled in automatically right after this update.
ALTER TABLE chat_sessions ADD COLUMN customer_username TEXT;
CREATE INDEX IF NOT EXISTS idx_chat_sessions_customer_username ON chat_sessions (customer_username);
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('customer_username_backfill', '1');
