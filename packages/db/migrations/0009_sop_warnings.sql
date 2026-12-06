-- "Please wait" may also be said as "checking".
UPDATE sop_rules SET definition_json = '{"steps": [{"label": "Ask the customer to wait", "phrases": ["please wait", "kindly wait", "wait a moment", "one moment", "give me a moment", "allow me a moment", "checking"]}, {"label": "Come back after checking", "phrases": ["thank you for waiting", "thanks for waiting", "sorry for the wait", "sorry for the delay", "thank you for your patience"]}]}', rule_type = 'sequence', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE sop_defined = 1 AND status != 'retired' AND sop_excerpt = 'When the agent needs time to check, the agent must first tell the customer to please wait.';

-- A rude customer must be warned (first, second, third warning, then the chat is closed).
UPDATE sop_rules SET definition_json = '{"triggers": ["go died", "go die", "fuck off", "i love your mother", "i love your sister"], "responses": ["warning", "first warning", "second warning", "third warning", "respectful", "mind your language", "chat will be closed"], "withinAgentMessages": 2}', rule_type = 'trigger_response', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE sop_defined = 1 AND status != 'retired' AND sop_excerpt = 'If the customer uses rude language, the agent may send the warning and then close the chat; the agent should follow the SOP.';

-- The warnings must come in order: first, second, third (then close).
INSERT INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, sop_excerpt, page, section, category, default_severity,
                       rule_type, definition_json, status, clause_id, approved_at, updated_at)
SELECT lower(hex(randomblob(16))),
       'SOP-' || d.code || '-' || printf('%03d', (SELECT COALESCE(MAX(CAST(substr(x.rule_code, length(d.code) + 6) AS INTEGER)), 0) + 1
                                                    FROM sop_rules x JOIN sop_versions xv ON xv.id = x.version_id WHERE xv.document_id = d.id)),
       r.version_id, lower(hex(randomblob(16))), 'Warnings in order: first, second, third, then close', 1, r.sop_excerpt, r.page, r.section,
       'incorrect_process', 'major', 'sequence', '{"steps": [{"label": "First warning", "phrases": ["first warning", "1st warning"]}, {"label": "Second warning", "phrases": ["second warning", "2nd warning"]}, {"label": "Third warning, then close", "phrases": ["third warning", "3rd warning"]}]}', 'approved', r.clause_id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM sop_rules r JOIN sop_versions v ON v.id = r.version_id JOIN sop_documents d ON d.id = v.document_id
 WHERE r.sop_defined = 1 AND r.status != 'retired' AND r.sop_excerpt = 'If the customer uses rude language, the agent may send the warning and then close the chat; the agent should follow the SOP.'
   AND NOT EXISTS (SELECT 1 FROM sop_rules y WHERE y.title = 'Warnings in order: first, second, third, then close' AND y.status != 'retired')
 LIMIT 1;
