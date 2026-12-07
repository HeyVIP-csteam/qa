-- Usernames written without a colon ("Username afaq112233") are recognised now: look again in the
-- chats that have none yet (filled in automatically right after this update).
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('customer_username_backfill', '1');
