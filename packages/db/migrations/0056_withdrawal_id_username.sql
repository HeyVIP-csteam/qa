-- "Ask for the withdrawal ID first": not a mistake when the player already gave the username / ID, or the
-- agent asked for the username or an ID (username, user ID, player ID, account ID, withdrawal ID …) in any words.
UPDATE sop_rules
   SET definition_json = json_set(definition_json,
         '$.skipIfDetailsGiven', json('true'),
         '$.responses', json((
           SELECT json_group_array(value) FROM (
             SELECT DISTINCT value FROM (
               SELECT value FROM json_each(COALESCE(json_extract(sop_rules.definition_json, '$.responses'), '[]'))
               UNION ALL
               SELECT value FROM json_each('["username","user name","user id","userid","id","your id","account id","player id","game id","withdrawal id","id number","id send","id share","id bhej","id bhejein","id dein","username bhej","username bhejein","username dein","apna id","apna username","यूजरनेम","आईडी","یوزرنیم","یوزر نیم","آئی ڈی","యూజర్‌నేమ్","ఐడి"]')
             )
           )
         )),
         '$.notMistakeWhen', 'The player already gave the username and / or an ID (user ID, withdrawal ID, account ID), a screenshot or a form; or the agent asked for the username or an ID in any words or language (e.g. "please share your username and ID", "apna username bhejein").'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'trigger_response' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-018' OR lower(title) LIKE 'ask for the withdrawal id%');
-- Unreviewed chats with this finding are checked again (also when the rule was already retired: the finding goes).
INSERT OR REPLACE INTO icx_state (key, value)
VALUES ('recheck_rule_codes', trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',SOP-F1-018', ','));
DELETE FROM icx_state WHERE key = 'recheck_rule_cursor';
