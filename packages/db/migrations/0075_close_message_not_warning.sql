-- The standard close-chat message ("as you have received the previous two warnings, I will temporarily close the
-- chatroom …") is sent to players who stopped replying, with no warnings at all, in many wordings (INR, PKR):
-- 1. "Warnings in order": the last step alone (no earlier warning in the chat) is not out of order.
-- 2. "Do not close the chat too early": that message is the close, not an "anything else?" question.
-- Unreviewed chats with these findings are checked again.
UPDATE sop_rules
   SET definition_json = json_set(definition_json, '$.lastAloneOk', json('true'),
         '$.notMistakeWhen', 'The close-chat message alone ("as you have received the previous two warnings, I will close the chatroom …") sent to a player who stopped replying is not a warning out of order. The agent said the warnings in another language (Roman Urdu / Hindi, Urdu, Hindi …).'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'sequence' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F2-001' OR lower(title) LIKE 'warnings in order%');
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT rule_code), ',')
  FROM sop_rules
 WHERE status != 'retired' AND (rule_code = 'SOP-F2-001' OR lower(title) LIKE 'warnings in order%' OR title = 'Do not close the chat too early')
HAVING COUNT(*) > 0;
DELETE FROM icx_state WHERE key = 'recheck_rule_cursor';
