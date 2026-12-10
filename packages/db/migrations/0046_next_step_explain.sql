-- "Give the next step when money did not arrive": asking the player to explain the problem in detail is a
-- next step too (the player often only pressed a workflow option such as "Withdrawal Pending").
UPDATE sop_rules
   SET definition_json = json_set(definition_json,
         '$.responses', json((SELECT json_group_array(value) FROM (
            SELECT value FROM json_each(sop_rules.definition_json, '$.responses')
            UNION SELECT value FROM json_each('["explain","in detail","more detail","more details","describe","tell me your issue","tell us your issue","what issue","what problem","which issue","share the details","tafseel","tafsil","batayen","bataen","btain","bata den","bata dein","bataiye","batao","issue kya","masla kya","kya masla","kya issue","kya problem","vivaran","विस्तार","बताइए","تفصیل","بتائیں","వివరంగా","ವಿವರ"]')))),
         '$.notMistakeWhen', 'The player already gave proof (form, UTR / TID, screenshot, picture). The agent asked to check the account / refresh, asked for proof, told the usual time and asked the player to wait, or asked the player to explain the problem in detail (e.g. "kindly tafseel se batayen"), in any words or language. The player stopped replying and the agent asked whether the player is still there before closing.'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'trigger_response' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-016' OR lower(title) LIKE 'give the next step when money%');
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' ||
            COALESCE((SELECT group_concat(DISTINCT rule_code) FROM sop_rules WHERE status != 'retired' AND rule_type = 'trigger_response'
                       AND (rule_code = 'SOP-F1-016' OR lower(title) LIKE 'give the next step when money%')), 'SOP-F1-016'), ',');
