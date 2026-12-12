-- Two SOP rules added to F1 (customer service SOP):
-- 1. Premature closing: after "anything else?" / "are you still connected?", the chat closed less than 2 min later
--    with no reply from the player. A reply (ok / no / thanks …) lets the agent close at once.
-- 2. Wrong brand: the agent shared another brand's information or link (e.g. Crickex chat with Mostplay / BetJili).
INSERT INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, sop_excerpt, page, section, category, default_severity,
                       rule_type, definition_json, status, clause_id, approved_at, updated_at)
SELECT lower(hex(randomblob(16))),
       'SOP-' || d.code || '-' || printf('%03d', (SELECT COALESCE(MAX(CAST(substr(x.rule_code, length(d.code) + 6) AS INTEGER)), 0) + 1
                                                    FROM sop_rules x JOIN sop_versions xv ON xv.id = x.version_id WHERE xv.document_id = d.id)),
       r.version_id, lower(hex(randomblob(16))), 'Do not close the chat too early', 1,
       'Premature closing: after asking "anything else?" or "are you still connected?", the agent must wait at least 2 minutes for the player''s reply before closing. Closing within 2 minutes with no reply is a mistake. If the player replies (OK / no / thanks), the agent may close at once.',
       r.page, r.section, 'missing_closing', 'minor', 'message_hygiene',
       '{"checks":["early_close"],"minCloseMinutes":2,"maxLength":1000,"notMistakeWhen":"The player replied after the question (OK, no, thanks, thank you …), or the chat stayed open 2 minutes or more after it."}',
       'approved', r.clause_id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM sop_rules r JOIN sop_versions v ON v.id = r.version_id JOIN sop_documents d ON d.id = v.document_id
 WHERE r.status != 'retired' AND r.sop_defined = 1 AND (r.rule_code = 'SOP-F1-002' OR lower(r.title) LIKE 'ask "anything else"%')
   AND NOT EXISTS (SELECT 1 FROM sop_rules y WHERE y.title = 'Do not close the chat too early' AND y.status != 'retired')
 LIMIT 1;
INSERT INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, sop_excerpt, page, section, category, default_severity,
                       rule_type, definition_json, status, clause_id, approved_at, updated_at)
SELECT lower(hex(randomblob(16))),
       'SOP-' || d.code || '-' || printf('%03d', (SELECT COALESCE(MAX(CAST(substr(x.rule_code, length(d.code) + 6) AS INTEGER)), 0) + 1
                                                    FROM sop_rules x JOIN sop_versions xv ON xv.id = x.version_id WHERE xv.document_id = d.id)),
       r.version_id, lower(hex(randomblob(16))), 'Share only the chat''s own brand', 1,
       'Wrong brand information: the agent must not share links or information of another brand (e.g. a Crickex chat with Mostplay or BetJili information).',
       r.page, r.section, 'wrong_information', 'major', 'message_hygiene',
       '{"checks":["wrong_brand"],"maxLength":1000,"notMistakeWhen":"The brand named is the chat''s own brand, or the player asked about the other brand and the agent only said it is a different site."}',
       'approved', r.clause_id, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now')
  FROM sop_rules r JOIN sop_versions v ON v.id = r.version_id JOIN sop_documents d ON d.id = v.document_id
 WHERE r.status != 'retired' AND r.sop_defined = 1 AND (r.rule_code = 'SOP-F1-002' OR lower(r.title) LIKE 'ask "anything else"%')
   AND NOT EXISTS (SELECT 1 FROM sop_rules y WHERE y.title = 'Share only the chat''s own brand' AND y.status != 'retired')
 LIMIT 1;
-- Unreviewed chats of the last 31 days are checked again with the new rules (newest first).
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('recheck_all_before', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
