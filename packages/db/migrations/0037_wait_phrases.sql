-- "Tell the customer to wait while checking": asking for a moment in other words counts too
-- ("please give us a moment", "let me check", "thoda wait kijiye" …).
UPDATE sop_rules
   SET definition_json = json_set(definition_json,
         '$.steps[0].phrases', json('["please wait","kindly wait","wait a moment","one moment","give me a moment","allow me a moment","checking","give us a moment","allow us a moment","a moment please","moment please","just a moment","a few moments","few minutes","a minute","a second","give me a minute","give us a minute","hold on","please hold","bear with","let me check","let us check","i will check","i''ll check","we will check","we''ll check","i am checking","we are checking","checking this","check this for you","check it for you","checking for you","please stay connected","thoda wait","wait kijiye","wait karein","wait kare","wait kariye","ek minute","ek second","thoda time","kuch der","intezar","intezaar","ruko","check kar raha","check kar rahi","check karta","check karti","check karke","konchem wait","wait cheyandi","check chestha","check chesta"]'),
         '$.notMistakeWhen', 'The agent asked the player to wait in any words or language (e.g. "please give us a moment", "let me check", "thoda wait kijiye"). "Thank you for your patience" said only as a polite closing, without the agent going away to check.'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE rule_type = 'sequence' AND status != 'retired' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-009' OR lower(title) LIKE 'tell the customer to wait%');
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' ||
            COALESCE((SELECT group_concat(DISTINCT rule_code) FROM sop_rules WHERE rule_type = 'sequence' AND status != 'retired'
                       AND (rule_code = 'SOP-F1-009' OR lower(title) LIKE 'tell the customer to wait%')), 'SOP-F1-009'), ',');
