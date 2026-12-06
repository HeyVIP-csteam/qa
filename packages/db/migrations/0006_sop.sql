-- SOP management: rule authoring, approval and versions.

-- Separate permission to approve rules (puts them into effect). Grant it to any role in Permissions.
INSERT OR IGNORE INTO role_permissions (role, permission) VALUES
  ('super_admin', 'sop.approve_rules'),
  ('qa_manager', 'sop.approve_rules');

ALTER TABLE sop_versions ADD COLUMN clause_count INTEGER;
ALTER TABLE sop_versions ADD COLUMN candidate_count INTEGER;
ALTER TABLE sop_versions ADD COLUMN note TEXT;

ALTER TABLE sop_rules ADD COLUMN clause_id TEXT;            -- sentence the rule was made from
ALTER TABLE sop_rules ADD COLUMN created_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sop_rules ADD COLUMN updated_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sop_rules ADD COLUMN carried_from TEXT;         -- rule id in the previous SOP version
ALTER TABLE sop_rules ADD COLUMN needs_reconfirm INTEGER NOT NULL DEFAULT 0 CHECK (needs_reconfirm IN (0,1));
CREATE INDEX idx_sop_rules_version ON sop_rules (version_id);

-- General checks that are NOT in any SOP. Off ("draft") until someone turns them on.
-- They are labelled "Not Defined in SOP" and capped at Minor (enforced by a CHECK in 0001).
INSERT OR IGNORE INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, category, default_severity, rule_type, definition_json, status) VALUES
  ('gen-greeting', 'GEN-GREETING', NULL, 'gen-greeting', 'Greet the customer in the first reply', 0, 'missing_greeting', 'minor', 'required_phrase',
   '{"phrases":["hello","hi","good morning","good afternoon","good evening","welcome","namaste","assalam","您好","你好"],"scope":"first"}', 'draft'),
  ('gen-closing', 'GEN-CLOSING', NULL, 'gen-closing', 'Close the chat politely', 0, 'missing_closing', 'minor', 'required_phrase',
   '{"phrases":["anything else","have a nice day","have a good day","thank you for contacting","thanks for contacting","祝您"],"scope":"last"}', 'draft'),
  ('gen-first-response', 'GEN-FIRST-RESPONSE', NULL, 'gen-first-response', 'First reply within 2 minutes', 0, 'poor_customer_handling', 'minor', 'response_time',
   '{"measure":"first_response","maxSeconds":120}', 'draft'),
  ('gen-hygiene', 'GEN-HYGIENE', NULL, 'gen-hygiene', 'No all-capitals, empty or repeated messages', 0, 'unprofessional_communication', 'opportunity_for_improvement', 'message_hygiene',
   '{"checks":["all_caps","empty","duplicate"],"maxLength":1000}', 'draft');
