-- "Warn a rude customer, then close": a warning in any words or language counts (e.g. the Kannada
-- "if abusive language is used the chat may be muted ... please be respectful"), within 3 replies.
UPDATE sop_rules
   SET title = 'Warn the player who uses rude words',
       definition_json = json_set(definition_json,
         '$.withinAgentMessages', 3,
         '$.responses', json('["warning","first warning","second warning","third warning","final warning","respectful","respect","polite","mind your language","watch your language","abusive","abuse","offensive","inappropriate","bad language","foul language","mute","muted","blocked","chat will be closed","close the chat","tameez","izzat","gaali","gali mat","bhasha","अपशब्द","गाली","सम्मान","बदतमीज़ी","بدتمیزی","گالی","احترام","అసభ్య","గౌరవ","ಅವಹೇಳನ","ಅವಹೇಳನಕಾರಿ","ಮ್ಯೂಟ್","ಗೌರವ","ಎಚ್ಚರಿಕೆ","அவமரியாதை","மரியாதை","অসম্মান","সম্মান"]'),
         '$.notMistakeWhen', 'The agent warned the player in any words or language (asked to be respectful / polite, said abusive words are not allowed, said the chat may be muted or closed), within 3 replies. The rude words were not aimed at the agent (e.g. quoting someone). This rule is about the PLAYER being rude, never about the agent.'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'trigger_response' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-013' OR lower(title) LIKE 'warn a rude customer%');
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' ||
            COALESCE((SELECT group_concat(DISTINCT rule_code) FROM sop_rules WHERE status != 'retired' AND rule_type IN ('trigger_response', 'required_phrase')
                       AND (rule_code IN ('SOP-F1-013', 'SOP-F1-002') OR lower(title) LIKE 'warn the player%' OR lower(title) LIKE 'ask "anything else"%')), 'SOP-F1-013,SOP-F1-002'), ',');
