-- Money rules rewritten with the QA lead (10 Dec 2026):
-- A. Never GUARANTEE when money arrives. Telling the usual time ("within 24 hours", "4-5 working days")
--    and asking the player to wait is allowed. Replaces "Do not promise withdrawal time" and
--    "Do not promise deposit time".
-- B. When the player says money did not arrive, the agent gives a next step: check the account /
--    refresh, send proof, or wait the usual time. Replaces "Ask for UTR and screenshot" and
--    "Ask for the withdrawal ID first".

UPDATE sop_rules SET
  title = 'Never guarantee when money arrives',
  sop_excerpt = 'Agents must never guarantee when a deposit or withdrawal will arrive (e.g. "guaranteed", "100% today", "pakka aa jayega"). Telling the usual time (e.g. "within 24 hours", "4-5 working days") and asking the player to wait patiently is allowed.',
  definition_json = json_object(
    'phrases', json('["guaranteed","i guarantee","we guarantee","guarantee you","100% will","100% today","100 percent","surely today","definitely today","pakka aa jayega","pakka mil jayega","100% aa jayega","confirm aa jayega","guarantee hai"]'),
    'scope', 'any', 'ignoreNegated', json('true'),
    'notMistakeWhen', 'Telling the usual processing time and asking the player to wait (e.g. "it will be credited within 24 hours", "it may take 4-5 working days", "please wait patiently"). Negative sentences such as "we cannot guarantee". Quoting the player.'),
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'forbidden_phrase' AND (rule_code = 'SOP-F1-019' OR lower(title) LIKE 'do not promise withdrawal time%');

UPDATE sop_rules SET status = 'retired', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'forbidden_phrase' AND lower(title) LIKE 'do not promise deposit time%';

UPDATE sop_rules SET
  title = 'Give the next step when money did not arrive',
  sop_excerpt = 'When the player says a deposit or withdrawal did not arrive, the agent must give a next step: ask the player to check the account or refresh the page, ask for proof (UTR / TID, payment screenshot, bank statement, withdrawal ID, username), or tell the usual processing time and ask the player to wait.',
  definition_json = json_object(
    'triggers', json('["deposit not received","deposit not credited","withdrawal not received","withdrawal pending","withdrawal not credited","amount not received","amount not credited","money not received","not received","not credited","paisa nahi aaya","paise nahi aaye","paisa nai aya","paisay nai ai","abhi tak nahi aaya","abhi tak paisay nai ai","credit nahi hua","deposit nahi aaya","withdrawal nahi aaya","raledu","ravaledu"]'),
    'responses', json('["refresh","reload","check your balance","check your account","check your wallet","check your bank","bank statement","log out","logout","login again","log in again","balance check","page refresh","refresh kijiye","utr","tid","transaction id","screenshot","deposit slip","receipt","proof","withdrawal id","username","within 24 hours","24 hours","working days","business days","please wait","wait patiently","be patient","patience","processing","in process","under process","intezar","thoda wait","wait kijiye"]'),
    'withinAgentMessages', 3,
    'skipIfDetailsGiven', json('true'),
    'notMistakeWhen', 'The player already gave proof (form, UTR / TID, screenshot, picture). The agent asked to check the account / refresh, asked for proof, or told the usual time and asked the player to wait, in any words or language. The player stopped replying and the agent asked whether the player is still there before closing.'),
  category = 'incorrect_process', default_severity = 'major',
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'trigger_response' AND (rule_code = 'SOP-F1-016' OR lower(title) LIKE 'ask for utr%');

UPDATE sop_rules SET status = 'retired', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'trigger_response' AND (rule_code = 'SOP-F1-018' OR lower(title) LIKE 'ask for the withdrawal id%');

-- Chats with findings of these four rules (not reviewed yet) are checked again with the new rules.
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' ||
            COALESCE((SELECT group_concat(DISTINCT rule_code) FROM sop_rules
                       WHERE lower(title) IN ('never guarantee when money arrives', 'give the next step when money did not arrive')
                          OR lower(title) LIKE 'do not promise deposit time%' OR lower(title) LIKE 'ask for the withdrawal id%'),
                     'SOP-F1-016,SOP-F1-018,SOP-F1-019'), ',');
