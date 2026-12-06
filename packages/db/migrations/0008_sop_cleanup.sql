-- 1. General checks (Not Defined in SOP) removed: QA follows the uploaded SOP only.
--    They were never turned on, so no QA result refers to them.
DELETE FROM sop_rules WHERE sop_defined = 0 AND id IN ('gen-greeting', 'gen-closing', 'gen-first-response', 'gen-hygiene') AND status != 'approved';

-- 2. The two SOP rows uploaded without a check get their check and take effect.
UPDATE sop_rules SET rule_type = 'sequence', definition_json = '{"steps": [{"label": "Ask the customer to wait", "phrases": ["please wait", "kindly wait", "wait a moment", "one moment", "give me a moment", "allow me a moment"]}, {"label": "Come back after checking", "phrases": ["thank you for waiting", "thanks for waiting", "sorry for the wait", "sorry for the delay", "thank you for your patience"]}]}', status = 'approved',
       approved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE sop_defined = 1 AND status = 'candidate'
   AND sop_excerpt = 'When the agent needs time to check, the agent must first tell the customer to please wait.';

UPDATE sop_rules SET rule_type = 'trigger_response', definition_json = '{"triggers": ["go died", "go die", "fuck off", "i love your mother", "i love your sister"], "responses": ["warning", "respectful", "mind your language", "abusive", "chat will be closed", "close this chat", "closing this chat"], "withinAgentMessages": 2}', status = 'approved',
       approved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE sop_defined = 1 AND status = 'candidate'
   AND sop_excerpt = 'If the customer uses rude language, the agent may send the warning and then close the chat; the agent should follow the SOP.';
