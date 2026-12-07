-- 1. Chats whose pictures / voice messages / files were stored without their link are read again
--    (the new version replaces the stored one and is checked again; reviewed chats are kept).
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('reread_media', '1');
-- 2. The spam check no longer counts voice messages / pictures, and "anything else?" is not expected
--    after "Are you still connected?" got no answer: chats with those findings are checked again.
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes', COALESCE(group_concat(DISTINCT rule_code), '')
  FROM sop_rules
 WHERE status != 'retired' AND definition_json IS NOT NULL
   AND (rule_type = 'message_hygiene' OR (rule_type = 'required_phrase' AND json_extract(definition_json, '$.scope') = 'last'));
