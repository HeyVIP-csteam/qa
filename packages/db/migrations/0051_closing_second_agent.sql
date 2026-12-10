-- The closing check ("anything else") is not judged when an unnamed sender (a second agent) wrote after the
-- agent's last reply. Unreviewed chats are checked again.
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT rule_code), ',')
  FROM sop_rules
 WHERE status != 'retired' AND rule_type = 'required_phrase' AND json_extract(definition_json, '$.scope') = 'last'
HAVING COUNT(*) > 0;
DELETE FROM icx_state WHERE key = 'recheck_rule_cursor';
