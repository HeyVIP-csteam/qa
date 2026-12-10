-- "Do not promise withdrawal time": the single word "immediately" is too common ("credited immediately
-- once received" is not a promise of time), so it is no longer a forbidden word.
UPDATE sop_rules
   SET definition_json = json_set(definition_json, '$.phrases',
         (SELECT json_group_array(value) FROM json_each(sop_rules.definition_json, '$.phrases') WHERE lower(trim(value)) <> 'immediately')),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE rule_type = 'forbidden_phrase' AND status != 'retired' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-019' OR lower(title) LIKE 'do not promise withdrawal time%')
   AND EXISTS (SELECT 1 FROM json_each(sop_rules.definition_json, '$.phrases') WHERE lower(trim(value)) = 'immediately')
   AND (SELECT COUNT(*) FROM json_each(sop_rules.definition_json, '$.phrases') WHERE lower(trim(value)) <> 'immediately') > 0;
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' ||
            COALESCE((SELECT group_concat(DISTINCT rule_code) FROM sop_rules WHERE rule_type = 'forbidden_phrase' AND status != 'retired'
                       AND (rule_code = 'SOP-F1-019' OR lower(title) LIKE 'do not promise withdrawal time%')), 'SOP-F1-019'), ',');
