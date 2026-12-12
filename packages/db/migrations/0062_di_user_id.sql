-- Player ID = ICX's "DI User ID" (customer.metadata.user_id). Every chat of the last 31 days is read again
-- (newest first, spare capacity only) so it shows that ID instead of a name guessed from the messages.
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('reread_missing_usernames', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
