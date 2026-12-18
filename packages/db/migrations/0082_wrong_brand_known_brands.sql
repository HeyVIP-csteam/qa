-- "Share only the chat's own brand" now knows every brand the agents handle (seen in ICX, e.g. SBJ66, KV8,
-- JeetWin), not only the listed ones: check the chats again so those brands are found.
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('recheck_all_before', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
