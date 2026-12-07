-- AI second opinion on each finding (a person still decides with Confirm / Reject).
-- Engine findings stay read-only, so the AI verdict lives in its own table.
CREATE TABLE IF NOT EXISTS ai_finding_reviews (
  finding_id TEXT PRIMARY KEY REFERENCES qa_findings(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  verdict    TEXT NOT NULL CHECK (verdict IN ('mistake','not_mistake')),
  reason     TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_finding_reviews_session ON ai_finding_reviews (session_id, verdict);
ALTER TABLE chat_sessions ADD COLUMN ai_reviewed_at TEXT;
ALTER TABLE chat_sessions ADD COLUMN ai_review_neurons REAL;
CREATE INDEX IF NOT EXISTS idx_chat_sessions_ai_review ON chat_sessions (ai_reviewed_at, qa_status);

-- Written exceptions ("Not a mistake when …") for every active rule, so people and the AI read the
-- rules the same way. Only filled where nothing is written yet; editable in SOP Library.
UPDATE sop_rules SET definition_json = json_set(definition_json, '$.notMistakeWhen',
  'The player already gave the details (deposit form, username, UTR / TID, screenshot, picture or file). The agent asked for any of the details (username, ID, deposit slip / screenshot, UTR / TID / transaction ID), in any language. The player stopped replying and the agent asked whether the player is still there before closing.')
 WHERE rule_type = 'trigger_response' AND status != 'retired' AND definition_json IS NOT NULL
   AND json_extract(definition_json, '$.skipIfDetailsGiven') = 1 AND json_extract(definition_json, '$.notMistakeWhen') IS NULL;

UPDATE sop_rules SET definition_json = json_set(definition_json, '$.notMistakeWhen',
  'The agent asked whether the player is still there in any language (e.g. "Kya ap abi bi connected hen?", "Are you there?"). The player replied after the agent''s first message, so the question was not needed.')
 WHERE rule_type = 'required_phrase' AND status != 'retired' AND definition_json IS NOT NULL
   AND json_extract(definition_json, '$.scope') = 'if_customer_silent' AND json_extract(definition_json, '$.notMistakeWhen') IS NULL;

UPDATE sop_rules SET definition_json = json_set(definition_json, '$.notMistakeWhen',
  'The player stopped replying and the agent closed after asking whether the player is still there. The player ended the chat. The same closing words in another language (Roman Urdu / Hindi, Urdu, Hindi, Telugu …) count.')
 WHERE rule_type = 'required_phrase' AND status != 'retired' AND definition_json IS NOT NULL
   AND json_extract(definition_json, '$.scope') = 'last' AND json_extract(definition_json, '$.notMistakeWhen') IS NULL;

UPDATE sop_rules SET definition_json = json_set(definition_json, '$.notMistakeWhen',
  'Voice messages, pictures and files are never spam. A standard message repeated only because the player kept asking the same thing far apart in time is not spam.')
 WHERE rule_type = 'message_hygiene' AND status != 'retired' AND definition_json IS NOT NULL
   AND json_extract(definition_json, '$.notMistakeWhen') IS NULL;

UPDATE sop_rules SET definition_json = json_set(definition_json, '$.notMistakeWhen',
  'The agent said the same thing in another language (Roman Urdu / Hindi, Urdu, Hindi, Telugu …). The situation of the rule did not really happen in this chat.')
 WHERE status != 'retired' AND definition_json IS NOT NULL AND json_extract(definition_json, '$.notMistakeWhen') IS NULL
   AND rule_type IN ('required_phrase','trigger_response','sequence','template_similarity');

UPDATE sop_rules SET definition_json = json_set(definition_json, '$.notMistakeWhen',
  'The words appear in a negative sentence or as a quote of the player, not as the agent''s own promise or statement.')
 WHERE status != 'retired' AND definition_json IS NOT NULL AND json_extract(definition_json, '$.notMistakeWhen') IS NULL
   AND rule_type IN ('forbidden_phrase','fact_value');
