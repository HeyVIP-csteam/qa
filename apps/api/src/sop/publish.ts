import { parseRuleDefinition, type ExecutableRule, type RuleType, type Severity } from '@icx/shared';

/**
 * Rebuild the rule set that the engine uses: every approved rule of an ACTIVE SOP version, plus the
 * approved general checks (Not Defined in SOP). Each publish is a new numbered snapshot, so every QA
 * result can say exactly which rules it was checked with. Nothing is written if nothing changed.
 */
export async function publishRuleSet(db: D1Database, userId: string | null): Promise<{ version: number; ruleCount: number; changed: boolean }> {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.rule_code, r.title, r.sop_defined, r.category, r.default_severity, r.rule_type, r.definition_json, r.recommended_reply
         FROM sop_rules r
         LEFT JOIN sop_versions v ON v.id = r.version_id
         LEFT JOIN sop_documents d ON d.id = v.document_id
        WHERE r.status = 'approved'
          AND (r.sop_defined = 0 OR (v.status = 'active' AND d.status = 'active'))
        ORDER BY r.rule_code`,
    )
    .all<{
      id: string;
      rule_code: string;
      title: string;
      sop_defined: number;
      category: string;
      default_severity: Severity;
      rule_type: RuleType;
      definition_json: string;
      recommended_reply: string | null;
    }>();

  const rules: ExecutableRule[] = [];
  for (const r of results) {
    let def: unknown;
    try {
      def = JSON.parse(r.definition_json);
    } catch {
      continue;
    }
    const parsed = parseRuleDefinition(r.rule_type, def);
    if (!parsed.ok) continue; // never publish a rule the engine cannot run
    rules.push({
      id: r.id,
      ruleCode: r.rule_code,
      title: r.title,
      sopDefined: r.sop_defined === 1,
      category: r.category,
      severity: r.default_severity,
      ruleType: r.rule_type,
      definition: parsed.value,
      recommendedReply: r.recommended_reply,
    });
  }
  const snapshot = JSON.stringify(rules);
  const latest = await db
    .prepare(`SELECT version, rules_snapshot_json FROM rule_sets ORDER BY version DESC LIMIT 1`)
    .first<{ version: number; rules_snapshot_json: string }>();
  if (latest && latest.rules_snapshot_json === snapshot) return { version: latest.version, ruleCount: rules.length, changed: false };
  // Next number computed inside the INSERT, so two publishes at the same moment cannot collide.
  const row = await db
    .prepare(
      `INSERT INTO rule_sets (version, rule_ids_json, rules_snapshot_json, activated_by)
       SELECT COALESCE(MAX(version), 0) + 1, ?1, ?2, ?3 FROM rule_sets RETURNING version`,
    )
    .bind(JSON.stringify(rules.map((r) => r.id)), snapshot, userId)
    .first<{ version: number }>();
  return { version: row!.version, ruleCount: rules.length, changed: true };
}
