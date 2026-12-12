-- DI User ID is also read from the "DI ID" ("<site>_<user id>"): the re-read of the last 31 days starts again.
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('reread_missing_usernames', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
