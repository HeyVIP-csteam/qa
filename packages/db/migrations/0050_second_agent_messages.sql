-- Chats handed to a second agent: that agent's messages were stored as "Unknown sender" (system), so
-- closing / sir / wait checks missed them. They are read again (after new chats, with spare capacity).
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('reread_unknown_senders', '1');
