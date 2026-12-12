-- Spam rule: its sentence shows the count actually checked (e.g. "sent 5 times" after the setting was changed).
UPDATE sop_rules
   SET sop_excerpt = replace(sop_excerpt, 'sent 3 times', 'sent ' || json_extract(definition_json, '$.duplicateTimes') || ' times')
 WHERE status != 'retired' AND rule_type = 'message_hygiene' AND sop_excerpt LIKE '%sent 3 times%'
   AND json_extract(definition_json, '$.duplicateTimes') IS NOT NULL AND json_extract(definition_json, '$.duplicateTimes') != 3;
