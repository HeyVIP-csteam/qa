-- "Are we still connected?" asked in Roman Urdu / Hindi / Urdu / Telugu now counts:
-- chats with that finding (not reviewed yet) are checked again. Added to any codes already waiting.
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' ||
            COALESCE((SELECT group_concat(DISTINCT rule_code) FROM sop_rules
                       WHERE rule_type = 'required_phrase' AND status != 'retired'
                         AND json_extract(definition_json, '$.scope') = 'if_customer_silent'), 'SOP-F1-003'), ',');
