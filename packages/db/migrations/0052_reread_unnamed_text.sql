-- Agent messages that ICX did not name were stored as grey system notes (e.g. the agent before a transfer).
-- Unreviewed chats with such notes are read again (after new chats, with spare capacity).
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('reread_unknown_senders', '1');
