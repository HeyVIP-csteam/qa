-- "Send a greeting / welcome message": the workflow's (or bot's) welcome message counts, so the agent is
-- not marked for not repeating it.
UPDATE sop_rules
   SET definition_json = json_set(definition_json,
         '$.autoCounts', json('true'),
         '$.notMistakeWhen', 'The agent sent a greeting or welcome message in any reply, in any language (English, Hindi, Urdu, Telugu, Kannada, Tamil, Bengali, Roman Hindi / Urdu …), or the workflow / bot already sent the welcome message (e.g. "Welcome to Crickex India Telegram Support!"). Only a chat with no welcome at all is a mistake.'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'required_phrase' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-001' OR lower(title) LIKE 'send a greeting%');
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT rule_code), ',')
  FROM sop_rules
 WHERE status != 'retired' AND rule_type = 'required_phrase' AND (rule_code = 'SOP-F1-001' OR lower(title) LIKE 'send a greeting%')
HAVING COUNT(*) > 0;
DELETE FROM icx_state WHERE key = 'recheck_rule_cursor';
