-- "Ask anything else before closing": the last replies that say something are looked at (up to three), so a
-- stray ".tha" / "ok" after the closing does not hide it. Urdu / Hindi closing words added. Unreviewed chats re-checked.
UPDATE sop_rules
   SET definition_json = json_set(definition_json, '$.phrases', json((
         SELECT json_group_array(value) FROM (SELECT DISTINCT value FROM (
           SELECT value FROM json_each(json_extract(sop_rules.definition_json, '$.phrases'))
           UNION ALL SELECT value FROM json_each('["kuch aur madad","koi aur madad","aur madad","koi aur masla","koi aur issue","any other issue","any other query","anything further","کچھ اور","مزید مدد","کوئی اور","और कुछ","कोई और","और मदद"]')))
       ))),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'required_phrase' AND definition_json IS NOT NULL
   AND json_extract(definition_json, '$.scope') = 'last'
   AND (rule_code = 'SOP-F1-002' OR lower(title) LIKE 'ask "anything else"%' OR lower(title) LIKE 'ask anything else%');
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT rule_code), ',')
  FROM sop_rules
 WHERE status != 'retired' AND rule_type = 'required_phrase' AND json_extract(definition_json, '$.scope') = 'last'
HAVING COUNT(*) > 0;
DELETE FROM icx_state WHERE key = 'recheck_rule_cursor';
