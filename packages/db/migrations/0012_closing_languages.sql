-- Closing: "anything else" in every language the agents use, checked in the last two agent replies.
UPDATE sop_rules SET definition_json = '{"phrases": ["anything else", "any further assistance", "further assistance", "anything more", "have a nice day", "have a good day", "thank you for contacting", "thank you for reaching out", "aur kuch", "kuch aur", "inkemaina", "inkedaina", "inka emaina", "inkenaina", "vere ethavathu", "और कुछ", "कुछ और", "اور کچھ", "کچھ اور", "ఇంకేమైనా", "ఇంకేదైనా", "வேறு ஏதாவது", "আর কিছু"], "scope": "last"}', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE sop_defined = 1 AND status != 'retired' AND rule_type = 'required_phrase'
   AND sop_excerpt LIKE 'Before closing the chat, agents must ask whether there is anything else they can help with%';
