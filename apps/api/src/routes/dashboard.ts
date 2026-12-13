import { businessDay } from '@icx/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { currencyScope, mustUser, requireAuth, requirePermission, teamScope } from '../auth/middleware';
import { HttpError } from '../lib/http';

/**
 * Dashboard figures. Everything is read from the pre-aggregated daily_stats table
 * (one row per day x agent), and aggregated inside D1, so a 30-day view of 100 agents
 * reads ~3,000 rows and the Worker does almost no CPU work.
 */
export const dashboardRoutes = new Hono<AppEnv>();
dashboardRoutes.use('*', requireAuth);

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);

interface TotalsRow {
  chats: number | null;
  agents: number | null;
  pass: number | null;
  fail: number | null;
  review: number | null;
  findings: number | null;
  critical: number | null;
  major: number | null;
  minor: number | null;
  ofi: number | null;
  sop_checks: number | null;
  sop_violations: number | null;
  score_sum: number | null;
}

const TOTALS_SQL = `SUM(chats) AS chats, COUNT(DISTINCT CASE WHEN chats > 0 THEN agent_id END) AS agents,
  SUM(pass) AS pass, SUM(fail) AS fail, SUM(review) AS review, SUM(findings) AS findings,
  SUM(critical) AS critical, SUM(major) AS major, SUM(minor) AS minor, SUM(ofi) AS ofi,
  SUM(sop_checks) AS sop_checks, SUM(sop_violations) AS sop_violations, SUM(score_sum) AS score_sum`;

function shapeTotals(r: TotalsRow | null) {
  const n = (v: number | null | undefined) => v ?? 0;
  const evaluated = n(r?.pass) + n(r?.fail) + n(r?.review);
  return {
    chats: n(r?.chats),
    agents: n(r?.agents),
    evaluated,
    pass: n(r?.pass),
    fail: n(r?.fail),
    review: n(r?.review),
    passRate: evaluated ? n(r?.pass) / evaluated : null,
    failRate: evaluated ? n(r?.fail) / evaluated : null,
    findings: n(r?.findings),
    critical: n(r?.critical),
    major: n(r?.major),
    minor: n(r?.minor),
    ofi: n(r?.ofi),
    // Share of evaluated chats with no SOP-defined violation.
    sopCompliance: n(r?.sop_checks) ? 1 - n(r?.sop_violations) / n(r?.sop_checks) : null,
    avgScore: evaluated ? n(r?.score_sum) / evaluated : null,
  };
}

dashboardRoutes.get('/', requirePermission('dashboard.view', 'dashboard.view_summary_only'), async (c) => {
  const user = mustUser(c.get('user'));
  const today = businessDay();
  const q = z
    .object({
      from: ymd.default(addDays(today, -29)),
      to: ymd.default(today),
      teamId: z.string().max(64).optional(),
      /** Currency = ICX workspace of the agent's team (INR, PKR). */
      workspace: z.string().max(16).optional(),
      agentId: z.string().max(64).optional(),
    })
    .parse(c.req.query());
  const span = daysBetween(q.from, q.to);
  if (span < 0) throw new HttpError(422, 'INVALID_DATE_RANGE');
  if (span > 366) throw new HttpError(422, 'DATE_RANGE_TOO_LONG');

  // Filters (team leaders are always pinned to their own team).
  const scope = teamScope(user);
  const where = ['date BETWEEN ?1 AND ?2'];
  const extra: string[] = [];
  if (!scope.all) {
    extra.push(scope.teamId ?? '');
    where.push(`team_id = ?${2 + extra.length}`);
  }
  if (q.teamId) {
    extra.push(q.teamId);
    where.push(`team_id = ?${2 + extra.length}`);
  }
  if (q.workspace) {
    extra.push(q.workspace);
    where.push(`team_id IN (SELECT id FROM teams WHERE workspace = ?${2 + extra.length})`);
  }
  const allowed = currencyScope(user);
  if (allowed) {
    extra.push(JSON.stringify(allowed));
    where.push(`team_id IN (SELECT id FROM teams WHERE workspace IN (SELECT value FROM json_each(?${2 + extra.length})))`);
  }
  if (q.agentId) {
    extra.push(q.agentId);
    where.push(`agent_id = ?${2 + extra.length}`);
  }
  // Agents marked as Bot are never counted.
  where.push(`agent_id NOT IN (SELECT id FROM agents WHERE kind = 'bot')`);
  const w = where.join(' AND ');
  const prevTo = addDays(q.from, -1);
  const prevFrom = addDays(prevTo, -span);
  const summaryOnly = !user.permissions.includes('dashboard.view');

  const db = c.env.DB;
  const stmts = [
    db.prepare(`SELECT ${TOTALS_SQL} FROM daily_stats WHERE ${w}`).bind(q.from, q.to, ...extra),
    db.prepare(`SELECT ${TOTALS_SQL} FROM daily_stats WHERE ${w}`).bind(prevFrom, prevTo, ...extra),
    db
      .prepare(
        `SELECT date, SUM(chats) AS chats, SUM(pass) AS pass, SUM(fail) AS fail, SUM(review) AS review,
                SUM(critical) AS critical, SUM(major) AS major, SUM(minor) AS minor, SUM(ofi) AS ofi
           FROM daily_stats WHERE ${w} GROUP BY date ORDER BY date`,
      )
      .bind(q.from, q.to, ...extra),
    db
      .prepare(
        `SELECT j.key AS category, SUM(j.value) AS count
           FROM daily_stats d, json_each(d.by_category_json) j
          WHERE ${w.replace(/\b(date|team_id|agent_id)\b/g, 'd.$1')}
          GROUP BY j.key ORDER BY count DESC`,
      )
      .bind(q.from, q.to, ...extra),
  ];
  if (!summaryOnly) {
    stmts.push(
      db
        .prepare(
          `SELECT d.agent_id AS agentId, a.name, a.agent_code AS agentCode, t.name AS teamName,
                  SUM(d.chats) AS chats, SUM(d.pass) + SUM(d.fail) + SUM(d.review) AS evaluated,
                  SUM(d.fail) AS fail, SUM(d.findings) AS findings, SUM(d.critical) AS critical,
                  SUM(d.score_sum) AS scoreSum
             FROM daily_stats d JOIN agents a ON a.id = d.agent_id LEFT JOIN teams t ON t.id = a.team_id
            WHERE ${w.replace(/\b(date|team_id|agent_id)\b/g, 'd.$1')}
            GROUP BY d.agent_id HAVING SUM(d.chats) > 0
            ORDER BY chats DESC LIMIT 200`,
        )
        .bind(q.from, q.to, ...extra),
    );
  }
  const [cur, prev, trendRes, catRes, agentRes] = await db.batch(stmts);

  // Fill days without data with zeros so the time axis is continuous.
  const byDate = new Map((trendRes!.results as Record<string, number | string>[]).map((r) => [r.date as string, r]));
  const trend = Array.from({ length: span + 1 }, (_, i) => {
    const date = addDays(q.from, i);
    const r = byDate.get(date) as Record<string, number> | undefined;
    const evaluated = (r?.pass ?? 0) + (r?.fail ?? 0) + (r?.review ?? 0);
    return {
      date,
      chats: r?.chats ?? 0,
      critical: r?.critical ?? 0,
      major: r?.major ?? 0,
      minor: r?.minor ?? 0,
      ofi: r?.ofi ?? 0,
      passRate: evaluated ? (r?.pass ?? 0) / evaluated : null,
    };
  });

  // "Needs review": Review chats nobody has reviewed yet (a reviewed one no longer waits for a reviewer).
  const sw = w.replace(/\bdate BETWEEN/, 's.conversation_date BETWEEN').replace(/\bteam_id\b/g, 'COALESCE(s.team_id, a.team_id)').replace(/\bagent_id\b/g, 's.agent_id');
  const pending = await db
    .prepare(
      `SELECT SUM(CASE WHEN s.qa_status = 'review' AND s.reviewed_at IS NULL AND s.human_status IS NULL THEN 1 ELSE 0 END) AS n,
              SUM(CASE WHEN s.reviewed_at IS NOT NULL OR s.human_status IS NOT NULL THEN 1 ELSE 0 END) AS reviewed
         FROM chat_sessions s JOIN agents a ON a.id = s.agent_id
        WHERE ${sw} AND (s.qa_status = 'review' OR s.reviewed_at IS NOT NULL OR s.human_status IS NOT NULL)`,
    )
    .bind(q.from, q.to, ...extra)
    .first<{ n: number | null; reviewed: number | null }>();

  return c.json({
    range: { from: q.from, to: q.to, previousFrom: prevFrom, previousTo: prevTo },
    totals: { ...shapeTotals(cur!.results[0] as TotalsRow), pendingReview: pending?.n ?? 0, reviewedChats: pending?.reviewed ?? 0 },
    previous: shapeTotals(prev!.results[0] as TotalsRow),
    trend,
    categories: catRes!.results,
    agents: summaryOnly
      ? null
      : (agentRes!.results as { evaluated: number; scoreSum: number; fail: number }[]).map(({ scoreSum, ...a }) => ({
          ...a,
          avgScore: a.evaluated ? scoreSum / a.evaluated : null,
          failRate: a.evaluated ? a.fail / a.evaluated : null,
        })),
  });
});
