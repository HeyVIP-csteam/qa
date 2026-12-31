import { Hono } from 'hono';
import { z } from 'zod';
import { CATEGORY_LABELS } from '@icx/shared';
import type { AppEnv, AuthUser } from '../env';
import { currencyScope, mustUser, requireAuth, requirePermission, teamScope } from '../auth/middleware';
import { HttpError } from '../lib/http';

/**
 * QA overview: every finding of the period with where its review stands (pending / confirmed /
 * rejected), the same numbers grouped by day, agent, team, rule, category, brand and severity.
 * One grouped query for the findings (status = latest confirm / reject), one for the chats.
 */
export const overviewRoutes = new Hono<AppEnv>();
overviewRoutes.use('*', requireAuth, requirePermission('reports.view'));

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const query = z.object({
  from: day,
  to: day,
  workspace: z.string().trim().min(2).max(10).optional(),
  team: z.enum(['internal', 'outsource']).optional(),
});
const SEV = ['critical', 'major', 'minor'] as const;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function scope(user: AuthUser, q: z.infer<typeof query>, teamExpr: string, first: number) {
  const where: string[] = [];
  const args: unknown[] = [];
  const add = (sql: string, v: unknown) => {
    args.push(v);
    where.push(sql.replace('?', `?${first + args.length - 1}`));
  };
  const ts = teamScope(user);
  if (!ts.all) add(`${teamExpr} = ?`, ts.teamId ?? '');
  const cur = currencyScope(user);
  if (cur) add(`${teamExpr} IN (SELECT id FROM teams WHERE workspace IN (SELECT value FROM json_each(?)))`, JSON.stringify(cur));
  if (q.workspace) add(`${teamExpr} IN (SELECT id FROM teams WHERE workspace = ?)`, q.workspace);
  if (q.team) add(`a.agent_type = ?`, q.team);
  return { sql: where.length ? ` AND ${where.join(' AND ')}` : '', args };
}

// Latest confirm / reject decision of a finding; none = pending. The latest severity a reviewer set wins.
const STATUS = `COALESCE((SELECT rv.decision FROM qa_reviews rv WHERE rv.finding_id = f.id AND rv.decision IN ('confirmed','rejected')
                  ORDER BY rv.created_at DESC, rv.id DESC LIMIT 1), 'pending')`;
const SEVERITY = `COALESCE((SELECT r.new_severity FROM qa_reviews r WHERE r.finding_id = f.id AND r.decision = 'severity_changed'
                  ORDER BY r.created_at DESC LIMIT 1), f.severity)`;

interface Counts {
  chats?: number;
  found: number;
  pending: number;
  confirmed: number;
  rejected: number;
  critical: number;
  major: number;
  minor: number;
}
const zero = (): Counts => ({ found: 0, pending: 0, confirmed: 0, rejected: 0, critical: 0, major: 0, minor: 0 });
function add(c: Counts, status: string, sev: string, n: number) {
  c.found += n;
  if (status === 'confirmed' || status === 'rejected' || status === 'pending') c[status] += n;
  if (status === 'confirmed' && (SEV as readonly string[]).includes(sev)) c[sev as (typeof SEV)[number]] += n;
}

function parse(c: { req: { query: () => Record<string, string> } }) {
  const q = query.parse(c.req.query());
  const days = Math.round((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000) + 1;
  if (!(days >= 1) || days > 366) throw new HttpError(422, 'REPORT_RANGE_INVALID');
  return { q, days };
}

overviewRoutes.get('/', requirePermission('chats.view'), async (c) => {
  const user = mustUser(c.get('user'));
  const { q, days } = parse(c);
  const prev = { from: isoDay(Date.parse(q.from) - days * 86_400_000), to: isoDay(Date.parse(q.from) - 86_400_000) };
  const db = c.env.DB;
  const fScope = scope(user, q, 'COALESCE(s.team_id, a.team_id)', 3);
  const dScope = scope(user, q, 'd.team_id', 3);

  const findingsStmt = (from: string, to: string, detail: boolean) =>
    db
      .prepare(
        `SELECT ${detail ? `s.conversation_date AS date, s.agent_id AS agentId, COALESCE(s.team_id, a.team_id) AS teamId, s.brand, f.rule_code AS rule, f.category,` : ''}
                ${SEVERITY} AS sev, ${STATUS} AS status, COUNT(*) AS n
           FROM qa_findings f JOIN chat_sessions s ON s.id = f.session_id JOIN agents a ON a.id = s.agent_id
          WHERE s.conversation_date BETWEEN ?1 AND ?2 AND a.kind <> 'bot'${fScope.sql}
          GROUP BY ${detail ? 'date, agentId, teamId, s.brand, rule, f.category, ' : ''}sev, status`,
      )
      .bind(from, to, ...fScope.args);
  const chatsStmt = (from: string, to: string, detail: boolean) =>
    db
      .prepare(
        `SELECT ${detail ? 'd.date AS date, d.agent_id AS agentId, d.team_id AS teamId, ' : ''}SUM(d.chats) AS n
           FROM daily_stats d JOIN agents a ON a.id = d.agent_id
          WHERE d.date BETWEEN ?1 AND ?2 AND a.kind <> 'bot'${dScope.sql}
          ${detail ? 'GROUP BY d.date, d.agent_id, d.team_id' : ''}`,
      )
      .bind(from, to, ...dScope.args);

  const [found, prevFound, chats, prevChats] = await db.batch<Record<string, unknown>>([
    findingsStmt(q.from, q.to, true),
    findingsStmt(prev.from, prev.to, false),
    chatsStmt(q.from, q.to, true),
    chatsStmt(prev.from, prev.to, false),
  ]);
  const F = (found!.results ?? []) as { date: string; agentId: string; teamId: string | null; brand: string | null; rule: string; category: string; sev: string; status: string; n: number }[];
  const CH = (chats!.results ?? []) as { date: string; agentId: string; teamId: string | null; n: number }[];

  // Names of agents, teams and rules.
  const agentIds = [...new Set([...F.map((r) => r.agentId), ...CH.map((r) => r.agentId)])];
  const teamIds = [...new Set([...F.map((r) => r.teamId), ...CH.map((r) => r.teamId)].filter((x): x is string => !!x))];
  const codes = [...new Set(F.map((r) => r.rule))];
  const json = (l: string[]) => JSON.stringify(l);
  const [ag, tm, rl] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT id, COALESCE(NULLIF(real_name, ''), name) AS name, agent_type AS type FROM agents WHERE id IN (SELECT value FROM json_each(?1))`).bind(json(agentIds)),
    db.prepare(`SELECT id, name, workspace FROM teams WHERE id IN (SELECT value FROM json_each(?1))`).bind(json(teamIds)),
    db.prepare(`SELECT rule_code AS code, title FROM sop_rules WHERE rule_code IN (SELECT value FROM json_each(?1)) ORDER BY updated_at`).bind(json(codes)),
  ]);
  const agentOf = new Map((ag!.results as { id: string; name: string; type: string | null }[]).map((r) => [r.id, r]));
  const teamOf = new Map((tm!.results as { id: string; name: string; workspace: string | null }[]).map((r) => [r.id, r]));
  const titleOf = new Map((rl!.results as { code: string; title: string }[]).map((r) => [r.code, r.title]));

  const totals: Counts & { chats: number } = { ...zero(), chats: 0 };
  const prevTotals: Counts & { chats: number } = { ...zero(), chats: Number((prevChats!.results?.[0] as { n?: number } | undefined)?.n) || 0 };
  for (const r of (prevFound!.results ?? []) as { sev: string; status: string; n: number }[]) add(prevTotals, r.status, r.sev, Number(r.n));

  const groups = { day: new Map<string, Counts>(), agent: new Map<string, Counts>(), team: new Map<string, Counts>(), rule: new Map<string, Counts>(), category: new Map<string, Counts>(), brand: new Map<string, Counts>(), severity: new Map<string, Counts>() };
  const g = (m: Map<string, Counts>, k: string) => {
    let v = m.get(k);
    if (!v) m.set(k, (v = zero()));
    return v;
  };
  // Every day of the period has a row, also without findings.
  for (let i = 0; i < days; i++) g(groups.day, isoDay(Date.parse(q.from) + i * 86_400_000));
  for (const r of F) {
    const n = Number(r.n);
    add(totals, r.status, r.sev, n);
    add(g(groups.day, r.date), r.status, r.sev, n);
    add(g(groups.agent, r.agentId), r.status, r.sev, n);
    add(g(groups.team, r.teamId ?? ''), r.status, r.sev, n);
    add(g(groups.rule, r.rule), r.status, r.sev, n);
    add(g(groups.category, r.category), r.status, r.sev, n);
    add(g(groups.brand, r.brand || ''), r.status, r.sev, n);
    if ((SEV as readonly string[]).includes(r.sev)) add(g(groups.severity, r.sev), r.status, r.sev, n);
  }
  for (const r of CH) {
    const n = Number(r.n) || 0;
    totals.chats += n;
    const d = g(groups.day, r.date);
    d.chats = (d.chats ?? 0) + n;
    const a = g(groups.agent, r.agentId);
    a.chats = (a.chats ?? 0) + n;
    const t = g(groups.team, r.teamId ?? '');
    t.chats = (t.chats ?? 0) + n;
  }
  const typeLabel = (t: string | null | undefined) => (t === 'internal' ? 'Internal' : t === 'outsource' ? 'Outsource' : 'Type not set');
  const rows = <T,>(m: Map<string, Counts>, f: (k: string) => T) => [...m].map(([key, c]) => ({ key, ...f(key), ...c }));

  return c.json({
    range: { from: q.from, to: q.to },
    prev,
    totals,
    prevTotals,
    days: [...groups.day].sort((a, b) => a[0].localeCompare(b[0])).map(([date, c]) => ({ date, ...c, chats: c.chats ?? 0 })),
    groups: {
      agent: rows(groups.agent, (k) => {
        const a = agentOf.get(k);
        const t = [...CH, ...F].find((r) => r.agentId === k)?.teamId;
        const team = t ? teamOf.get(t) : undefined;
        return { name: a?.name ?? k, sub: [team?.name, team?.workspace, typeLabel(a?.type)].filter(Boolean).join(' · ') };
      }).map((r) => ({ ...r, chats: r.chats ?? 0 })),
      team: rows(groups.team, (k) => ({ name: teamOf.get(k)?.name ?? 'No team', sub: teamOf.get(k)?.workspace ?? undefined })).map((r) => ({ ...r, chats: r.chats ?? 0 })),
      rule: rows(groups.rule, (k) => ({ name: titleOf.get(k) ?? k, sub: k })),
      category: rows(groups.category, (k) => ({ name: CATEGORY_LABELS[k] ?? k })),
      brand: rows(groups.brand, (k) => ({ name: k || 'No brand' })),
      severity: SEV.filter((s) => groups.severity.has(s)).map((s) => ({ key: s, name: s[0]!.toUpperCase() + s.slice(1), ...groups.severity.get(s)! })),
    },
  });
});

/** The findings behind one number of the overview (up to 500, newest first). */
overviewRoutes.get('/findings', requirePermission('chats.view'), async (c) => {
  const user = mustUser(c.get('user'));
  const { q } = parse(c);
  const extra = z
    .object({
      status: z.enum(['found', 'pending', 'confirmed', 'rejected', 'critical', 'major', 'minor']).default('found'),
      group: z.enum(['day', 'agent', 'team', 'rule', 'category', 'brand', 'severity']).optional(),
      key: z.string().max(200).optional(),
    })
    .parse(c.req.query());
  const db = c.env.DB;
  const fScope = scope(user, q, 'COALESCE(s.team_id, a.team_id)', 3);
  const where: string[] = [];
  const args: unknown[] = [];
  const n0 = 3 + fScope.args.length;
  const push = (sql: string, v: unknown) => {
    args.push(v);
    where.push(sql.replace('?', `?${n0 + args.length - 1}`));
  };
  if (extra.status === 'pending' || extra.status === 'confirmed' || extra.status === 'rejected') push(`${STATUS} = ?`, extra.status);
  if (extra.status === 'critical' || extra.status === 'major' || extra.status === 'minor') {
    push(`${STATUS} = ?`, 'confirmed');
    push(`${SEVERITY} = ?`, extra.status);
  }
  if (extra.group && extra.key !== undefined) {
    const col: Record<string, string> = {
      day: 's.conversation_date',
      agent: 's.agent_id',
      team: "COALESCE(COALESCE(s.team_id, a.team_id), '')",
      rule: 'f.rule_code',
      category: 'f.category',
      brand: "COALESCE(s.brand, '')",
      severity: SEVERITY,
    };
    push(`${col[extra.group]} = ?`, extra.key);
  }
  const { results } = await db
    .prepare(
      `SELECT f.id, s.conversation_date AS date, COALESCE(NULLIF(a.real_name, ''), a.name) AS agent, s.brand, f.rule_code AS ruleCode,
              ${SEVERITY} AS severity, ${STATUS} AS status, f.reason, f.session_id AS chatId,
              (SELECT u.name FROM qa_reviews rv JOIN users u ON u.id = rv.reviewer_id WHERE rv.finding_id = f.id AND rv.decision IN ('confirmed','rejected')
                ORDER BY rv.created_at DESC, rv.id DESC LIMIT 1) AS reviewer
         FROM qa_findings f JOIN chat_sessions s ON s.id = f.session_id JOIN agents a ON a.id = s.agent_id
        WHERE s.conversation_date BETWEEN ?1 AND ?2 AND a.kind <> 'bot'${fScope.sql}${where.length ? ` AND ${where.join(' AND ')}` : ''}
        ORDER BY s.conversation_date DESC, s.ended_at DESC, f.message_seq LIMIT 500`,
    )
    .bind(q.from, q.to, ...fScope.args, ...args)
    .all<Record<string, unknown>>();
  const codes = [...new Set(results.map((r) => String(r.ruleCode)))];
  const titles = new Map(
    ((await db.prepare(`SELECT rule_code AS code, title FROM sop_rules WHERE rule_code IN (SELECT value FROM json_each(?1)) ORDER BY updated_at`).bind(JSON.stringify(codes)).all<{ code: string; title: string }>()).results).map((r) => [r.code, r.title]),
  );
  return c.json({ rows: results.map((r) => ({ ...r, title: titles.get(String(r.ruleCode)) ?? String(r.ruleCode) })) });
});
