-- "Address the customer as sir / dear / madam": the same respect in any language counts
-- (Urdu "سر" / "جناب", Hindi "सर" / "जी", Roman "sir ji" / "janab" / "sahab", Telugu, Kannada, Tamil, Bengali …).
UPDATE sop_rules
   SET definition_json = json_set(definition_json,
         '$.phrases', json('["sir","dear","madam","mam","maam","ma''am","sir ji","janab","jnab","sahab","sahib","saab","ji","bhai sahab","آپ جناب","سر","جناب","صاحب","محترم","محترمہ","सर","जी","श्रीमान","महोदय","मैडम","సర్","గారు","మేడమ్","ಸರ್","ಮೇಡಂ","சார்","மேடம்","স্যার","ম্যাডাম","ਸਰ","ਜੀ"]'),
         '$.notMistakeWhen', 'The agent addressed the player respectfully in any language (e.g. "سر", "جناب", "सर", "जी", "sir ji", "janab", "sahab", "సర్", "ಸರ್", "சார்"). Workflow and bot messages are not the agent.'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'required_phrase' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-004' OR lower(title) LIKE 'address the customer as sir%');
