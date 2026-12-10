-- "Warn the player who uses rude words": more Urdu / Hindi warning words; after three warnings no new warning is
-- expected (the chat is closed). Unreviewed chats re-checked.
UPDATE sop_rules
   SET definition_json = json_set(definition_json, '$.responses', json((
         SELECT json_group_array(value) FROM (SELECT DISTINCT value FROM (
           SELECT value FROM json_each(json_extract(sop_rules.definition_json, '$.responses'))
           UNION ALL SELECT value FROM json_each('["وارننگ","گالی گلوچ","بدسلوکی","بدسلوکی زبان","شائستگی","باعزت","چیٹ روم بند","چیٹ روم خود بخود","وارننگیں","वार्निंग","चेतावनी","warning de","warning di","last warning","civil and respectful","respectful dialogue","muted or closed"]')))
       ))),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'trigger_response' AND definition_json IS NOT NULL
   AND (rule_code = 'SOP-F1-013' OR lower(title) LIKE 'warn the player%');
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT rule_code), ',')
  FROM sop_rules
 WHERE status != 'retired' AND rule_type = 'trigger_response' AND (rule_code = 'SOP-F1-013' OR lower(title) LIKE 'warn the player%')
HAVING COUNT(*) > 0;
DELETE FROM icx_state WHERE key = 'recheck_rule_cursor';
-- "Warnings in order": the same three warnings in Urdu / Hindi.
UPDATE sop_rules
   SET definition_json = json_set(json_set(json_set(definition_json,
         '$.steps[0].phrases', json((SELECT json_group_array(value) FROM (SELECT DISTINCT value FROM (
           SELECT value FROM json_each(json_extract(sop_rules.definition_json, '$.steps[0].phrases'))
           UNION ALL SELECT value FROM json_each('["گالی گلوچ","خاموش یا بند","پہلی وارننگ","pehli warning","पहली चेतावनी"]')))))),
         '$.steps[1].phrases', json((SELECT json_group_array(value) FROM (SELECT DISTINCT value FROM (
           SELECT value FROM json_each(json_extract(sop_rules.definition_json, '$.steps[1].phrases'))
           UNION ALL SELECT value FROM json_each('["دوسری وارننگ","doosri warning","dusri warning","दूसरी चेतावनी"]')))))),
         '$.steps[2].phrases', json((SELECT json_group_array(value) FROM (SELECT DISTINCT value FROM (
           SELECT value FROM json_each(json_extract(sop_rules.definition_json, '$.steps[2].phrases'))
           UNION ALL SELECT value FROM json_each('["تیسری وارننگ","پچھلی دو وارننگیں","teesri warning","tesri warning","तीसरी चेतावनी","previous two warnings","two warnings"]')))))),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND rule_type = 'sequence' AND definition_json IS NOT NULL
   AND json_array_length(definition_json, '$.steps') >= 3
   AND (rule_code = 'SOP-F2-001' OR lower(title) LIKE 'warnings in order%');
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT rule_code), ',')
  FROM sop_rules
 WHERE status != 'retired' AND rule_type = 'sequence' AND (rule_code = 'SOP-F2-001' OR lower(title) LIKE 'warnings in order%')
HAVING COUNT(*) > 0;
