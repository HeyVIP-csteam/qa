-- "Welcome" (an ICX brand name that is an everyday word) was read as a brand by "Share only the chat's own
-- brand": check the chats with that rule's findings again so the wrong ones go away.
INSERT OR REPLACE INTO icx_state (key, value)
SELECT 'recheck_rule_codes',
       trim(COALESCE((SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'), '') || ',' || group_concat(DISTINCT rule_code), ',')
  FROM sop_rules
 WHERE status != 'retired' AND (rule_code = 'SOP-F1-021' OR title = 'Share only the chat''s own brand')
HAVING COUNT(*) > 0;
DELETE FROM icx_state WHERE key = 'recheck_rule_cursor';
