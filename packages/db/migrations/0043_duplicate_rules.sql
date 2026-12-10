-- The same SOP uploaded again as a NEW document made every rule twice (e.g. SOP-F1-002 and SOP-F8-001,
-- both "Ask "anything else" before closing"), so each mistake was reported twice. The newer copy of a
-- rule that is already in effect is retired; the older one (with its history and reviews) stays.
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT r.rule_code), ',')
  FROM sop_rules r
 WHERE r.status != 'retired'
   AND EXISTS (SELECT 1 FROM sop_rules o WHERE o.id <> r.id AND o.status = 'approved'
                AND lower(trim(o.title)) = lower(trim(r.title)) AND (o.created_at < r.created_at OR (o.created_at = r.created_at AND o.rule_code < r.rule_code)))
HAVING COUNT(*) > 0;

UPDATE sop_rules SET status = 'retired', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired'
   AND EXISTS (SELECT 1 FROM sop_rules o WHERE o.id <> sop_rules.id AND o.status = 'approved'
                AND lower(trim(o.title)) = lower(trim(sop_rules.title)) AND (o.created_at < sop_rules.created_at OR (o.created_at = sop_rules.created_at AND o.rule_code < sop_rules.rule_code)));
