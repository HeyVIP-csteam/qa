/** One-time: chats stored before usernames were kept get theirs from the stored messages. */
import { customerUsernameFrom, type ChatMessage } from '@icx/shared';

const FLAG = 'customer_username_backfill';

export async function backfillUsernamesIfPending(db: D1Database): Promise<void> {
  const flag = await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(FLAG).first<{ value: string }>();
  if (flag?.value !== '1') return;
  let after = '';
  for (;;) {
    const { results } = await db
      .prepare(`SELECT id, messages_json FROM chat_sessions WHERE customer_username IS NULL AND messages_json IS NOT NULL AND id > ?1 ORDER BY id LIMIT 100`)
      .bind(after)
      .all<{ id: string; messages_json: string }>();
    if (results.length === 0) break;
    after = results[results.length - 1]!.id;
    const stmts: D1PreparedStatement[] = [];
    for (const r of results) {
      let name: string | null = null;
      try {
        name = customerUsernameFrom(JSON.parse(r.messages_json) as ChatMessage[]);
      } catch {
        /* unreadable: skip */
      }
      if (name) stmts.push(db.prepare(`UPDATE chat_sessions SET customer_username = ?2 WHERE id = ?1`).bind(r.id, name));
    }
    if (stmts.length) await db.batch(stmts);
  }
  await db.prepare(`DELETE FROM icx_state WHERE key = ?1`).bind(FLAG).run();
}
