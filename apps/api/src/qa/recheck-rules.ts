/**
 * One-time follow-up after a rule changed in an update: chats with an unreviewed finding of that rule
 * are checked again with the current rules (reviewed chats keep their reviewed result).
 */
import type { Env } from '../env';
import { UsageGuard } from '../usage/guard';
import { recheckChat } from './run';

const KEY = 'recheck_rule_codes';

const CURSOR = 'recheck_rule_cursor';
/** Chats per batch; batches continue for up to TIME_BUDGET_MS per run (the rest on the next run, a minute later). */
const BATCH = 60;
const TIME_BUDGET_MS = 18_000;
const PARALLEL = 6;

export async function recheckRulesIfPending(db: D1Database): Promise<void> {
  const started = Date.now();
  // Keeps the free D1 write allowance for reading new chats: re-checks stop while today's writes are above 80%.
  const guard = new UsageGuard(db);
  const limits = await guard.limits();
  const roomFor = Math.ceil((limits.d1_rows_written.pause ?? 90_000) * 0.2);
  for (let round = 0; round < 20 && Date.now() - started < TIME_BUDGET_MS; round++) {
    if (!(await guard.canUse('d1_rows_written', roomFor))) return;
    if (!(await recheckBatch(db))) return;
  }
}

/** One batch; false when nothing is left. */
async function recheckBatch(db: D1Database): Promise<boolean> {
  const row = await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(KEY).first<{ value: string }>();
  if (!row?.value) return false;
  const codes = [...new Set(row.value.split(',').map((s) => s.trim()).filter(Boolean))].slice(0, 60);
  const after = (await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(CURSOR).first<{ value: string }>())?.value ?? '';
  let results: { id: string; d: string }[] = [];
  if (codes.length) {
    results = (
      await db
        .prepare(
          // Newest chats first (today's report is right first); the cursor is "date|id" of the last chat done.
          `SELECT DISTINCT f.session_id AS id, s.conversation_date AS d FROM qa_findings f
             JOIN chat_sessions s ON s.id = f.session_id AND s.reviewed_at IS NULL AND s.human_status IS NULL
            WHERE f.rule_code IN (${codes.map((_, i) => `?${i + 2}`).join(',')})
              AND (?1 = '' OR s.conversation_date < substr(?1, 1, 10) OR (s.conversation_date = substr(?1, 1, 10) AND f.session_id > substr(?1, 12)))
              AND NOT EXISTS (SELECT 1 FROM qa_reviews r WHERE r.session_id = f.session_id AND r.finding_id IS NOT NULL)
            ORDER BY s.conversation_date DESC, f.session_id LIMIT ${BATCH}`,
        )
        .bind(after, ...codes)
        .all<{ id: string; d: string }>()
    ).results;
    for (let i = 0; i < results.length; i += PARALLEL) {
      await Promise.all(
        results.slice(i, i + PARALLEL).map((r) =>
          recheckChat({ DB: db } as Env, r.id).catch(() => undefined /* a chat that cannot be checked again keeps its result */),
        ),
      );
    }
  }
  if (results.length === BATCH) {
    await db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES (?1, ?2)`).bind(CURSOR, `${results[results.length - 1]!.d}|${results[results.length - 1]!.id}`).run();
    return true;
  }
  await db.batch([db.prepare(`DELETE FROM icx_state WHERE key = ?1`).bind(KEY), db.prepare(`DELETE FROM icx_state WHERE key = ?1`).bind(CURSOR)]);
  return false;
}

/**
 * One-time (10 Dec 2026): the workflow welcome counted on every channel for a short time; it counts on
 * Telegram only. Unreviewed chats of other channels checked since then are checked again, newest first.
 */
export async function recheckLivechatGreetingIfPending(db: D1Database): Promise<void> {
  const flag = await db.prepare(`SELECT value FROM icx_state WHERE key = 'recheck_livechat_greeting'`).first<{ value: string }>();
  if (!flag?.value) return;
  const started = Date.now();
  const guard = new UsageGuard(db);
  const limits = await guard.limits();
  const roomFor = Math.ceil((limits.d1_rows_written.pause ?? 90_000) * 0.2);
  while (Date.now() - started < 8_000) {
    if (!(await guard.canUse('d1_rows_written', roomFor))) return;
    const { results } = await db
      .prepare(
        `SELECT id FROM chat_sessions
          WHERE source = 'icx' AND reviewed_at IS NULL AND human_status IS NULL AND evaluated_at >= ?1
            AND lower(COALESCE(channel, '')) NOT LIKE '%telegram%' AND (recheck_done_at IS NULL OR recheck_done_at < ?1)
          ORDER BY conversation_date DESC LIMIT ${BATCH}`,
      )
      .bind(flag.value)
      .all<{ id: string }>()
      .catch(() => ({ results: [] as { id: string }[] }));
    if (results.length === 0) {
      await db.prepare(`DELETE FROM icx_state WHERE key = 'recheck_livechat_greeting'`).run();
      return;
    }
    for (let i = 0; i < results.length; i += PARALLEL) {
      await Promise.all(results.slice(i, i + PARALLEL).map((r) => recheckChat({ DB: db } as Env, r.id).catch(() => undefined)));
    }
    const now = new Date().toISOString();
    await db.batch(results.map((r) => db.prepare(`UPDATE chat_sessions SET recheck_done_at = ?2 WHERE id = ?1`).bind(r.id, now)));
  }
}

/**
 * After new rules are added: every unreviewed chat of the last 31 days checked before then is checked again,
 * newest first, ~8 s a run, within the free write allowance (stops above 80%).
 */
export async function recheckAllIfPending(db: D1Database): Promise<void> {
  const flag = await db.prepare(`SELECT value FROM icx_state WHERE key = 'recheck_all_before'`).first<{ value: string }>();
  if (!flag?.value) return;
  const started = Date.now();
  const guard = new UsageGuard(db);
  const limits = await guard.limits();
  const roomFor = Math.ceil((limits.d1_rows_written.pause ?? 90_000) * 0.2);
  while (Date.now() - started < 8_000) {
    if (!(await guard.canUse('d1_rows_written', roomFor))) return;
    const { results } = await db
      .prepare(
        `SELECT id FROM chat_sessions
          WHERE reviewed_at IS NULL AND human_status IS NULL AND messages_json IS NOT NULL
            AND (evaluated_at IS NULL OR evaluated_at < ?1)
            AND conversation_date >= date('now', '-31 days')
          ORDER BY conversation_date DESC LIMIT ${BATCH}`,
      )
      .bind(flag.value)
      .all<{ id: string }>();
    if (results.length === 0) {
      await db.prepare(`DELETE FROM icx_state WHERE key = 'recheck_all_before'`).run();
      return;
    }
    for (let i = 0; i < results.length; i += PARALLEL) {
      await Promise.all(results.slice(i, i + PARALLEL).map((r) => recheckChat({ DB: db } as Env, r.id).catch(() => undefined)));
    }
    // A chat that cannot be checked keeps its old time: mark it so the loop moves on.
    await db.batch(results.map((r) => db.prepare(`UPDATE chat_sessions SET evaluated_at = ?2 WHERE id = ?1 AND (evaluated_at IS NULL OR evaluated_at < ?2)`).bind(r.id, flag.value)));
  }
}
