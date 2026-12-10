-- The same SOP was uploaded again as a new document after the first clean-up, so rules showed twice
-- (22 instead of 16). The original rule stays (with its history and every later fix) and takes the
-- newer SOP sentence; the newer copy is retired. From now on this happens every time rules are published.
UPDATE sop_rules SET sop_excerpt = (SELECT n.sop_excerpt FROM sop_rules n WHERE n.id <> sop_rules.id AND n.status <> 'retired' AND n.sop_excerpt IS NOT NULL
                                      AND lower(trim(n.title)) = lower(trim(sop_rules.title)) AND n.created_at > sop_rules.created_at AND (n.version_id IS NULL OR sop_rules.version_id IS NULL OR (SELECT document_id FROM sop_versions WHERE id = n.version_id) <> (SELECT document_id FROM sop_versions WHERE id = sop_rules.version_id))
                                    ORDER BY n.created_at DESC LIMIT 1)
 WHERE status = 'approved' AND sop_excerpt IS NOT NULL
   AND EXISTS (SELECT 1 FROM sop_rules n WHERE n.id <> sop_rules.id AND n.status <> 'retired' AND n.sop_excerpt IS NOT NULL
                AND lower(trim(n.title)) = lower(trim(sop_rules.title)) AND n.created_at > sop_rules.created_at AND (n.version_id IS NULL OR sop_rules.version_id IS NULL OR (SELECT document_id FROM sop_versions WHERE id = n.version_id) <> (SELECT document_id FROM sop_versions WHERE id = sop_rules.version_id)))
   AND NOT EXISTS (SELECT 1 FROM sop_rules o WHERE o.id <> sop_rules.id AND o.status = 'approved' AND lower(trim(o.title)) = lower(trim(sop_rules.title))
                    AND (o.created_at < sop_rules.created_at OR (o.created_at = sop_rules.created_at AND o.rule_code < sop_rules.rule_code)) AND (o.version_id IS NULL OR sop_rules.version_id IS NULL OR (SELECT document_id FROM sop_versions WHERE id = o.version_id) <> (SELECT document_id FROM sop_versions WHERE id = sop_rules.version_id)));
UPDATE sop_rules SET status = 'retired', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE status <> 'retired'
   AND EXISTS (SELECT 1 FROM sop_rules o WHERE o.id <> sop_rules.id AND o.status = 'approved' AND lower(trim(o.title)) = lower(trim(sop_rules.title))
                AND (o.created_at < sop_rules.created_at OR (o.created_at = sop_rules.created_at AND o.rule_code < sop_rules.rule_code)) AND (o.version_id IS NULL OR sop_rules.version_id IS NULL OR (SELECT document_id FROM sop_versions WHERE id = o.version_id) <> (SELECT document_id FROM sop_versions WHERE id = sop_rules.version_id)));
