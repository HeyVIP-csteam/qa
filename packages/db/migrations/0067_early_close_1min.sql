-- "Do not close the chat too early": wait at least 1 minute (was 2). Chats with this finding are re-checked.
UPDATE sop_rules
   SET definition_json = json_set(definition_json,
         '$.minCloseMinutes', 1,
         '$.notMistakeWhen', 'The player replied after the question (OK, no, thanks, thank you …), or the chat stayed open 1 minute or more after it.'),
       sop_excerpt = 'Premature closing: after asking "anything else?" or "are you still connected?", the agent must wait at least 1 minute for the player''s reply before closing. Closing within 1 minute with no reply is a mistake. If the player replies (OK / no / thanks), the agent may close at once.',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'message_hygiene' AND title = 'Do not close the chat too early';
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT rule_code), ',')
  FROM sop_rules WHERE status != 'retired' AND title = 'Do not close the chat too early'
HAVING COUNT(*) > 0;
DELETE FROM icx_state WHERE key = 'recheck_rule_cursor';
