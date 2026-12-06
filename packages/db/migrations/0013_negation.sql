-- "Must not say" now reads the meaning: a word in a negative sentence ("not possible ... immediately") is not a finding.
-- Words that must never appear at all keep matching even in a negative sentence.
UPDATE sop_rules SET definition_json = json_set(definition_json, '$.ignoreNegated', json('false')), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE sop_defined = 1 AND status != 'retired' AND rule_type = 'forbidden_phrase'
   AND (substr(sop_excerpt, 1, 45) = 'Agents must never mention any platform other '
        OR substr(sop_excerpt, 1, 45) = 'Agents must respect the customer and must nev'
        OR substr(sop_excerpt, 1, 45) = 'Agents must not call the customer bro or sist');
