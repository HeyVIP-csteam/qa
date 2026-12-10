-- The workflow / bot welcome counts for "Send a greeting / welcome message" on Telegram only (the Telegram
-- workflow sends the welcome; on Live chat the agent must greet). Unreviewed non-Telegram chats checked since
-- the change (10 Dec 2026, 17:00 Taipei) are checked again.
ALTER TABLE chat_sessions ADD COLUMN recheck_done_at TEXT;
UPDATE sop_rules
   SET definition_json = json_set(definition_json,
         '$.notMistakeWhen', 'The agent sent a greeting or welcome message in any reply, in any language (English, Hindi, Urdu, Telugu, Kannada, Tamil, Bengali, Roman Hindi / Urdu …). On Telegram only: the Telegram workflow already sent the welcome message (e.g. "Welcome to Crickex India Telegram Support!"). On Live chat the agent must greet.'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'required_phrase' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-001' OR lower(title) LIKE 'send a greeting%');
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('recheck_livechat_greeting', '2026-12-10T09:00:00.000Z');
