import { UsageGuard } from '../usage/guard';

/** Bot-only chats stored (agent "Workflow bot (no agent)"), not reviewed by anyone. */
const BOT_CHATS = `FROM chat_sessions s JOIN agents a ON a.id = s.agent_id
  WHERE a.kind = 'bot' AND s.reviewed_at IS NULL AND s.human_status IS NULL
    AND NOT EXISTS (SELECT 1 FROM qa_reviews r WHERE r.session_id = s.id)`;

export async function countBotChats(db: D1Database): Promise<number> {
  return (await db.prepare(`SELECT COUNT(*) AS n ${BOT_CHATS}`).first<{ n: number }>())?.n ?? 0;
}

/**
 * "Delete all bot-only chats": done in the background, 90 chats a batch, ~8 s a run, and only while today's
 * free write allowance is under 80%. The ICX reading queue keeps them as "bot-only, counted", so the reading
 * check still counts them and they are not read again.
 */
export async function deleteBotChatsIfPending(db: D1Database): Promise<void> {
  const flag = await db.prepare(`SELECT value FROM icx_state WHERE key = 'delete_bot_chats'`).first<{ value: string }>();
  if (!flag) return;
  const started = Date.now();
  const guard = new UsageGuard(db);
  const limits = await guard.limits();
  const roomFor = Math.ceil((limits.d1_rows_written.pause ?? 90_000) * 0.2);
  while (Date.now() - started < 8_000) {
    if (!(await guard.canUse('d1_rows_written', roomFor))) return;
    const { results } = await db.prepare(`SELECT s.id, s.source, s.external_chat_id AS ext ${BOT_CHATS} LIMIT 90`).all<{ id: string; source: string; ext: string }>();
    if (results.length === 0) {
      await db.prepare(`DELETE FROM icx_state WHERE key = 'delete_bot_chats'`).run();
      return;
    }
    const ids = results.map((r) => r.id);
    const marks = ids.map((_, i) => `?${i + 1}`).join(',');
    const exts = results.filter((r) => r.source === 'icx').map((r) => r.ext);
    const stmts: D1PreparedStatement[] = [
      db.prepare(`DELETE FROM ai_finding_reviews WHERE session_id IN (${marks})`).bind(...ids),
      db.prepare(`DELETE FROM qa_findings WHERE session_id IN (${marks})`).bind(...ids),
      db.prepare(`DELETE FROM translations WHERE session_id IN (${marks})`).bind(...ids),
      db.prepare(`DELETE FROM media_texts WHERE session_id IN (${marks})`).bind(...ids),
      db.prepare(`DELETE FROM chat_sessions WHERE id IN (${marks})`).bind(...ids),
    ];
    if (exts.length)
      stmts.push(
        db
          .prepare(
            `UPDATE icx_queue SET status = 'done', last_error = 'skipped: bot-only chat', reread = 0
              WHERE session_id IN (${exts.map((_, i) => `?${i + 1}`).join(',')})`,
          )
          .bind(...exts),
      );
    await db.batch(stmts);
    const done = Number(flag.value) || 0;
    await db.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('delete_bot_chats', ?1)`).bind(String(done + ids.length)).run();
    flag.value = String(done + ids.length);
  }
}
