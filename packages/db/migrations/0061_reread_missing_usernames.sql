-- Every stored ICX chat without a player name is read again (newest first, spare capacity only) to get the name
-- ICX shows (customer.metadata user_name, or the customer's name).
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('reread_missing_usernames', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
