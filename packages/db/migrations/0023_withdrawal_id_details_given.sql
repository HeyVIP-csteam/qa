-- "Ask for the withdrawal ID first": not needed when the player already gave their details
-- (username, an ID on its own, or a screenshot). Rule set is republished right after this update.
UPDATE sop_rules
   SET definition_json = json_set(definition_json, '$.skipIfDetailsGiven', json('true')),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE rule_type = 'trigger_response' AND status != 'retired' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-018' OR lower(title) LIKE 'ask for the withdrawal id%');
-- One-word usernames given after the bot asked for them are recognised now: look again.
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('customer_username_backfill', '1');
-- Chats that got this finding (and nobody reviewed yet) are checked again right after this update.
INSERT OR REPLACE INTO icx_state (key, value) VALUES ('recheck_rule_codes', 'SOP-F1-018');
