-- "Do not close the chat too early": the agent's closing notice ("you have been away, so I am closing the chat …")
-- is the close, not the question; the wait is measured from the question to that notice. Re-checked.
UPDATE sop_rules
   SET definition_json = json_set(definition_json,
         '$.notMistakeWhen', 'The player replied after the question (OK, no, thanks, thank you …); or the agent waited 1 minute or more after the question before the closing notice / closing the chat. The closing notice itself ("you have been away, so I am closing the chat …") is not the question.'),
       sop_excerpt = 'Premature closing: after asking "anything else?" or "are you still connected?", the agent must wait at least 1 minute for the player''s reply before sending the closing notice and closing the chat. Closing within 1 minute with no reply is a mistake. If the player replies (OK / no / thanks), the agent may close at once.',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'message_hygiene' AND title = 'Do not close the chat too early';
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT rule_code), ',')
  FROM sop_rules WHERE status != 'retired' AND title = 'Do not close the chat too early'
HAVING COUNT(*) > 0;
DELETE FROM icx_state WHERE key = 'recheck_rule_cursor';
