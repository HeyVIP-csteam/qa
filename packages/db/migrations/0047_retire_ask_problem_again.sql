-- Removed with the QA lead (10 Dec 2026): asking the player to explain the problem after the workflow is
-- fine, so "Do not ask the problem again after the workflow" is no longer a rule.
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT rule_code), ',')
  FROM sop_rules
 WHERE status != 'retired' AND lower(title) LIKE 'do not ask the problem again%'
HAVING COUNT(*) > 0;
UPDATE sop_rules SET status = 'retired', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status != 'retired' AND lower(title) LIKE 'do not ask the problem again%';
