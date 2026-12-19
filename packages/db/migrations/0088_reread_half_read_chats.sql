-- Chats found in a player's history were stored without checking that they were finished: some were stored
-- half-way. Each one of the last 30 days is read again (one-time, low priority; see rereadSiblingsIfPending).
-- The value is the cut-off time: chats queued after it were read with the new check and are skipped.
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('reread_siblings', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
