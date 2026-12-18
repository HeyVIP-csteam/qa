-- Brand links like https://pkgo1.com/SBJ66PKR or /KV8PKR are now matched to their brand: check the chats again.
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('recheck_all_before', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
