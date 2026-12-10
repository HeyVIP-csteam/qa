/**
 * One-time follow-up after a rule changed in an update: chats with an unreviewed finding of that rule
 * are checked again with the current rules (reviewed chats keep their reviewed result).
 */
import type { Env } from '../env';
import { recheckChat } from './run';

const KEY = 'recheck_rule_codes';

const CURSOR = 'recheck_rule_cursor';
/** Chats re-checked per run; the rest continue on the next run (about one a minute). */
const BATCH = 60;

export async function recheckRulesIfPending(db: D1Database): Promise<void> {
  const row = await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(KEY).first<{ value: string }>();
  if (!row?.value) return;
  const codes = [...new Set(row.value.split(',').map((s) => s.trim()).filter(Boolean))].slice(0, 60);
  const after = (await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(CURSOR).first<{ value: string }>())?.value ?? '';
  let results: { id: string }[] = [];
  if (codes.length) {
    results = (
      await db
        .prepare(
          `SELECT DISTINCT f.session_id AS id FROM qa_findings f JOIN chat_sessions s ON s.id = f.session_id AND s.reviewed_at IS NULL AND s.human_status IS NULL
            WHERE f.rule_code IN (${codes.map((_, i) => `?${i + 2}`).join(',')}) AND f.session_id > ?1
              AND NOT EXISTS (SELECT 1 FROM qa_reviews r WHERE r.session_id = f.session_id AND r.finding_id IS NOT NULL)
            ORDER BY f.session_id LIMIT ${BATCH}`,
        )
        .bind(after, ...codes)
        .all<{ id: string }>()
    ).results;
    for (const r of results) {
      try {
        await recheckChat({ DB: db } as Env, r.id);
      } catch {
        /* a chat that cannot be checked again keeps its result */
      }
    }
  }
  if (results.length === BATCH) {
    await db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES (?1, ?2)`).bind(CURSOR, results[results.length - 1]!.id).run();
    return;
  }
  await db.batch([db.prepare(`DELETE FROM icx_state WHERE key = ?1`).bind(KEY), db.prepare(`DELETE FROM icx_state WHERE key = ?1`).bind(CURSOR)]);
}
