-- "Ask for UTR and screenshot": not needed when the player already gave them
-- (the deposit form, a 12-digit UTR, or a screenshot). Rule set is republished right after this update.
UPDATE sop_rules
   SET definition_json = json_set(definition_json, '$.skipIfDetailsGiven', json('true')),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE rule_type = 'trigger_response' AND status != 'retired' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-016' OR lower(title) LIKE 'ask for utr%');
-- Chats that got this finding (and nobody reviewed yet) are checked again right after this update.
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes', COALESCE(group_concat(DISTINCT rule_code), 'SOP-F1-016')
  FROM sop_rules
 WHERE rule_type = 'trigger_response' AND status != 'retired'
   AND (rule_code = 'SOP-F1-016' OR lower(title) LIKE 'ask for utr%');
