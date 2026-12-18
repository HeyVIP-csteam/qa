/**
 * Rebuilds daily_stats from the stored results (chat status, score and findings). Used once after
 * an update that changes how days or teams are counted (migration 0019 sets 'stats_rebuild_pending').
 * Each chat counts on its own day (GMT+8) and under its own team (the team when it was checked).
 */
import { statsStatement } from './run';

const FLAG = 'stats_rebuild_pending';

export async function rebuildStatsIfPending(db: D1Database): Promise<boolean> {
  const flag = await db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(FLAG).first<{ value: string }>();
  if (flag?.value !== '1') return false;
  await rebuildDailyStats(db);
  await db.prepare(`DELETE FROM icx_state WHERE key = ?1`).bind(FLAG).run();
  return true;
}

export async function rebuildDailyStats(db: D1Database): Promise<number> {
  await db.prepare(`DELETE FROM daily_stats`).run();
  let after = '';
  let total = 0;
  for (;;) {
    const { results: chats } = await db
      .prepare(
        `SELECT s.id, s.agent_id, COALESCE(s.team_id, a.team_id) AS team_id, s.conversation_date, s.qa_status, s.qa_score
           FROM chat_sessions s JOIN agents a ON a.id = s.agent_id
          WHERE s.qa_status IN ('pass', 'fail', 'review') AND a.kind <> 'bot' AND s.id > ?1
          ORDER BY s.id LIMIT 80`,
      )
      .bind(after)
      .all<{ id: string; agent_id: string; team_id: string | null; conversation_date: string; qa_status: string; qa_score: number | null }>();
    if (chats.length === 0) break;
    after = chats[chats.length - 1]!.id;
    const { results: findings } = await db
      .prepare(
        `SELECT session_id, severity, category, rule_code AS ruleCode, sop_defined FROM qa_findings
          WHERE session_id IN (${chats.map((_, i) => `?${i + 1}`).join(',')})
            AND NOT EXISTS (SELECT 1 FROM manual_findings mf WHERE mf.finding_id = qa_findings.id)`,
      )
      .bind(...chats.map((c) => c.id))
      .all<{ session_id: string; severity: string; category: string; ruleCode: string; sop_defined: number }>();
    const byChat = new Map<string, typeof findings>();
    for (const f of findings) byChat.set(f.session_id, [...(byChat.get(f.session_id) ?? []), f]);
    const stmts = chats.map((c) =>
      statsStatement(
        db,
        c,
        {
          status: c.qa_status,
          score: c.qa_score ?? 0,
          findings: (byChat.get(c.id) ?? []).map((f) => ({ severity: f.severity as never, category: f.category, ruleCode: f.ruleCode, sopDefined: f.sop_defined === 1 })),
        },
        +1,
      ),
    );
    await db.batch(stmts);
    total += chats.length;
  }
  return total;
}
