import { parseRuleDefinition, type ExecutableRule, type RuleType, type Severity } from '@icx/shared';

/**
 * Rebuild the rule set that the engine uses: every approved rule of an ACTIVE SOP version, plus the
 * approved general checks (Not Defined in SOP). Each publish is a new numbered snapshot, so every QA
 * result can say exactly which rules it was checked with. Nothing is written if nothing changed.
 */
/** The stored list of currencies (JSON), cleaned; empty = every currency. */
export function currencyList(json: string | null): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim().toUpperCase()))].sort() : [];
  } catch {
    return [];
  }
}

export async function publishRuleSet(db: D1Database, userId: string | null): Promise<{ version: number; ruleCount: number; changed: boolean }> {
  await retireOlderDuplicates(db);
  const { results } = await db
    .prepare(
      `SELECT r.id, r.rule_code, r.title, r.sop_defined, r.category, r.default_severity, r.rule_type, r.definition_json, r.recommended_reply, r.currencies, r.created_at
         FROM sop_rules r
         LEFT JOIN sop_versions v ON v.id = r.version_id
         LEFT JOIN sop_documents d ON d.id = v.document_id
        WHERE r.status = 'approved'
          AND (r.sop_defined = 0 OR (v.status = 'active' AND d.status = 'active'))
        ORDER BY r.created_at, r.rule_code`,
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
      currencies: string | null;
      created_at: string;
    }>();

  const rules: ExecutableRule[] = [];
  // The same rule twice is checked once: the oldest copy (it keeps its history, reviews and later fixes).
  const seenTitles = new Set<string>();
  for (const r of results) {
    const key = r.title.trim().toLowerCase();
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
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
      // Only when set, so the rules of every currency stay exactly as they were.
      ...(currencyList(r.currencies).length ? { currencies: currencyList(r.currencies) } : {}),
    });
  }
  rules.sort((a, b) => a.ruleCode.localeCompare(b.ruleCode));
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
  await queueRecheckOfChangedRules(db, latest?.rules_snapshot_json ?? null, rules);
  return { version: row!.version, ruleCount: rules.length, changed: true };
}

/**
 * When a rule is changed or removed (SOP corrected, rule edited or deleted), chats that still carry its
 * finding and nobody has reviewed yet are checked again with the new rules in the background, so the
 * finding disappears or follows the new wording. Reviewed chats keep their reviewed result.
 */
async function queueRecheckOfChangedRules(db: D1Database, before: string | null, after: ExecutableRule[]): Promise<void> {
  if (!before) return;
  let old: ExecutableRule[] = [];
  try {
    old = JSON.parse(before) as ExecutableRule[];
  } catch {
    return;
  }
  const sig = (r: ExecutableRule) => JSON.stringify([r.title, r.severity, r.category, r.ruleType, r.definition, r.currencies ?? []]);
  const now = new Map(after.map((r) => [r.ruleCode, sig(r)]));
  const changed = old.filter((r) => now.get(r.ruleCode) !== sig(r)).map((r) => r.ruleCode);
  if (!changed.length) return;
  const cur = await db.prepare(`SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'`).first<{ value: string }>();
  const codes = [...new Set([...(cur?.value ?? '').split(',').map((x) => x.trim()).filter(Boolean), ...changed])];
  await db.batch([
    db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('recheck_rule_codes', ?1)`).bind(codes.join(',')),
    // Start the pass again from the first chat, so chats before the old position are not skipped.
    db.prepare(`DELETE FROM icx_state WHERE key = 'recheck_rule_cursor'`),
  ]);
}

/**
 * The same SOP uploaded again as a new document gives every rule a second copy. The original rule stays
 * (with its history, reviews and every later fix) and takes the newer SOP sentence; the newer copy is
 * retired, so the SOP list shows each rule once. Runs every time rules are published.
 */
export async function retireOlderDuplicates(db: D1Database): Promise<number> {
  // Copies in versions of the SAME document are the normal carry-over to a new version: never touched.
  const otherDoc = (a: string, b: string) =>
    `(${a}.version_id IS NULL OR ${b}.version_id IS NULL OR (SELECT document_id FROM sop_versions WHERE id = ${a}.version_id) <> (SELECT document_id FROM sop_versions WHERE id = ${b}.version_id))`;
  const dup = `SELECT 1 FROM sop_rules o WHERE o.id <> sop_rules.id AND o.status = 'approved' AND lower(trim(o.title)) = lower(trim(sop_rules.title))
                AND (o.created_at < sop_rules.created_at OR (o.created_at = sop_rules.created_at AND o.rule_code < sop_rules.rule_code)) AND ${otherDoc('o', 'sop_rules')}`;
  const [, r] = await db.batch([
    // The original takes the newest SOP sentence of its duplicate (what people read in the SOP list).
    db.prepare(
      `UPDATE sop_rules SET sop_excerpt = (SELECT n.sop_excerpt FROM sop_rules n WHERE n.id <> sop_rules.id AND n.status <> 'retired' AND n.sop_excerpt IS NOT NULL
                                             AND lower(trim(n.title)) = lower(trim(sop_rules.title)) AND n.created_at > sop_rules.created_at AND ${otherDoc('n', 'sop_rules')}
                                           ORDER BY n.created_at DESC LIMIT 1)
        WHERE status = 'approved' AND sop_excerpt IS NOT NULL
          AND EXISTS (SELECT 1 FROM sop_rules n WHERE n.id <> sop_rules.id AND n.status <> 'retired' AND n.sop_excerpt IS NOT NULL
                       AND lower(trim(n.title)) = lower(trim(sop_rules.title)) AND n.created_at > sop_rules.created_at AND ${otherDoc('n', 'sop_rules')})
          AND NOT EXISTS (${dup})`,
    ),
    db.prepare(`UPDATE sop_rules SET status = 'retired', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE status <> 'retired' AND EXISTS (${dup})`),
  ]);
  return r?.meta.changes ?? 0;
}
