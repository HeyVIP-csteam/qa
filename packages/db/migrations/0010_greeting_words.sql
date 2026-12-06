-- Greeting in the first reply: "Dear player" and "Welcome to …" also count as a greeting.
UPDATE sop_rules SET definition_json = '{"phrases": ["hello", "hi", "namaste", "assalam", "dear player", "dear", "welcome", "welcome to"], "scope": "first"}', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE sop_defined = 1 AND status != 'retired' AND rule_type = 'required_phrase'
   AND sop_excerpt = 'Agents must greet the customer in their first reply.';
