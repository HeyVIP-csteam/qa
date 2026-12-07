/**
 * One-time follow-up after a rule changed in an update: chats with an unreviewed finding of that rule
 * are checked again with the current rules (reviewed chats keep their reviewed result).
 */
import type { Env } from '../env';
import { recheckChat } from './run';

const KEY = 'recheck_rule_codes';

export async function recheckRulesIfPending(db: D1Database): Promise<void> {
  const row = await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(KEY).first<{ value: string }>();
  if (!row?.value) return;
  const codes = row.value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 20);
  if (codes.length) {
    const { results } = await db
      .prepare(
        `SELECT DISTINCT f.session_id AS id FROM qa_findings f
          WHERE f.rule_code IN (${codes.map((_, i) => `?${i + 1}`).join(',')})
            AND NOT EXISTS (SELECT 1 FROM qa_reviews r WHERE r.session_id = f.session_id AND r.finding_id IS NOT NULL)
          LIMIT 300`,
      )
      .bind(...codes)
      .all<{ id: string }>();
    for (const r of results) {
      try {
        await recheckChat({ DB: db } as Env, r.id);
      } catch {
        /* a chat that cannot be checked again keeps its result */
      }
    }
  }
  await db.prepare(`DELETE FROM icx_state WHERE key = ?1`).bind(KEY).run();
}
