-- "Reply in the customer's language" is no longer part of the SOP (deleted = retired; past results are kept).
UPDATE sop_rules SET status = 'retired', approved_by = NULL, approved_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE sop_defined = 1 AND status != 'retired'
   AND substr(sop_excerpt, 1, 45) = 'Agents must reply in the same language as the';
