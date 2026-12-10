-- "Warnings in order": the first warning is often given without the words "first warning" (e.g. "please be advised
-- that using abusive language may result in this chat being muted or closed … civil and respectful dialogue").
-- Such wording counts as the first warning. Unreviewed chats re-checked.
UPDATE sop_rules
   SET definition_json = json_set(definition_json, '$.steps[0].phrases', json((
         SELECT json_group_array(value) FROM (SELECT DISTINCT value FROM (
           SELECT value FROM json_each(json_extract(sop_rules.definition_json, '$.steps[0].phrases'))
           UNION ALL SELECT value FROM json_each('["first warning","1st warning","abusive language","abusive words","use of abusive","bad language","foul language","may result in this chat","muted or closed","chat being automatically","respectful dialogue","civil and respectful","respectful manner","please be respectful","language use","gali na","gaali na","galat alfaz","badtameezi","abuse na","تمیز سے بات","گالی","गाली","अपशब्द"]')))
       ))),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'sequence' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F2-001' OR lower(title) LIKE 'warnings in order%');
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT rule_code), ',')
  FROM sop_rules
 WHERE status != 'retired' AND rule_type = 'sequence' AND (rule_code = 'SOP-F2-001' OR lower(title) LIKE 'warnings in order%')
HAVING COUNT(*) > 0;
DELETE FROM icx_state WHERE key = 'recheck_rule_cursor';
