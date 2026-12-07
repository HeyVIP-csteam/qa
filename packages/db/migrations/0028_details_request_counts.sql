-- "Ask for the withdrawal ID / UTR": asking for the slip screenshot, TID, UTR or username also counts now.
-- Chats with those findings (not reviewed yet) are checked again; added to any codes already waiting.
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' ||
            COALESCE((SELECT group_concat(DISTINCT rule_code) FROM sop_rules
                       WHERE rule_type = 'trigger_response' AND status != 'retired'
                         AND json_extract(definition_json, '$.skipIfDetailsGiven') = 1), 'SOP-F1-018'), ',');
