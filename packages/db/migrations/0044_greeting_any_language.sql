-- "Greet in the first reply": a welcome message anywhere in the agent's replies counts (it is a mistake
-- only when the agent never sends one), in any language the agents use, Kannada included
-- ("ಸ್ವಾಗತ ಆಟಗಾರರೇ!").
UPDATE sop_rules
   SET title = 'Send a greeting / welcome message',
       definition_json = json_set(definition_json,
         '$.scope', 'any',
         '$.phrases', json('["hello","hi","hey","good morning","good afternoon","good evening","namaste","assalam","dear player","dear","welcome","welcome to","greetings","swagat","swagatam","namaskar","namaskaram","namaskara","vanakkam","khush aamdeed","khushamdeed","salam","adaab","sat sri akal","నమస్కారం","స్వాగతం","नमस्ते","नमस्कार","स्वागत","السلام علیکم","السلام","خوش آمدید","வணக்கம்","வரவேற்கிறோம்","নমস্কার","স্বাগতম","ಸ್ವಾಗತ","ನಮಸ್ಕಾರ","ಹಲೋ","സ്വാഗതം","നമസ്കാരം","સ્વાગત","નમસ્તે","ਸਤ ਸ੍ਰੀ ਅਕਾਲ","ਜੀ ਆਇਆਂ ਨੂੰ","ସ୍ୱାଗତ","ନମସ୍କାର"]'),
         '$.notMistakeWhen', 'The agent sent a greeting or welcome message in any reply, in any language (English, Hindi, Urdu, Telugu, Kannada, Tamil, Bengali, Roman Hindi / Urdu …). Only a chat where the agent never greets the player is a mistake.'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'required_phrase' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-001' OR lower(title) LIKE 'greet in the first reply%');
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' ||
            COALESCE((SELECT group_concat(DISTINCT rule_code) FROM sop_rules WHERE status != 'retired' AND rule_type = 'required_phrase'
                       AND (rule_code = 'SOP-F1-001' OR lower(title) LIKE 'send a greeting%')), 'SOP-F1-001'), ',');
