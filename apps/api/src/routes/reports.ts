import { Hono } from 'hono';
import { z } from 'zod';
import { CATEGORY_LABELS, SEVERITIES, businessDay, type Permission } from '@icx/shared';
import type { AppEnv, AuthUser } from '../env';
import { currencyScope, mustUser, requireAuth, requirePermission, teamScope } from '../auth/middleware';
import { auditStatement } from '../lib/audit';
import { HttpError, body } from '../lib/http';
import { getQaThresholds } from './settings';
import { getReaderConfig } from '../icx/config';
import { cachedIcxCounts, daysBetween, refreshIcxCounts } from '../icx/counts';

/**
 * QA Reports. Aggregate reports read the pre-aggregated daily_stats table (filled by the rule engine),
 * so even a year of data reads one row per agent per day. Detail reports (critical findings, drill-down)
 * read qa_findings for the chosen period and link to the exact message. Every report has the same
 * shape (columns + rows + totals) so the page and the Excel / PDF export use one renderer.
 */
export const reportRoutes = new Hono<AppEnv>();
reportRoutes.use('*', requireAuth, requirePermission('reports.view'));

export const REPORT_TYPES = ['daily', 'weekly', 'monthly', 'agent', 'team', 'category', 'sop', 'critical', 'repeat', 'reading'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

/** Per-agent and message-level reports need more than the summary permission. */
const NEEDS: Partial<Record<ReportType, Permission[]>> = {
  agent: ['dashboard.view', 'chats.view'],
  team: ['dashboard.view', 'chats.view'],
  repeat: ['dashboard.view', 'chats.view'],
  critical: ['chats.view'],
  reading: ['chats.view'],
};
export function canSee(user: AuthUser, type: ReportType): boolean {
  const need = NEEDS[type];
  return !need || need.some((p) => user.permissions.includes(p));
}

type Kind = 'text' | 'int' | 'pct' | 'score' | 'dec2' | 'date' | 'chat';
interface Column {
  key: string;
  label: string;
  kind: Kind;
}
interface Drill {
  from?: string;
  to?: string;
  agentId?: string;
  teamId?: string;
  ruleCode?: string;
  category?: string;
  severity?: string;
}
const hasFindingFilters = (q: { severity?: string; category?: string; review?: string; ruleCode?: string }) => !!(q.severity || q.category || q.review || q.ruleCode);
const AGENT_MATCH = `SELECT id FROM agents WHERE name LIKE ? OR email LIKE ? OR agent_code LIKE ?`;

const REVIEW_FILTERS = ['not_reviewed', 'confirmed', 'rejected', 'reviewed'] as const;
const query = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  teamId: z.string().max(64).optional(),
  agentId: z.string().max(64).optional(),
  /** Currency = ICX workspace of the agent's team (INR, PKR). */
  workspace: z.string().max(16).optional(),
  /** Agent name, e-mail or Agent ID (part of it). */
  q: z.string().trim().max(40).optional(),
  // Finding filters: severity, mistake category, human review, SOP rule.
  severity: z.enum(SEVERITIES).optional(),
  category: z.string().max(60).optional(),
  review: z.enum(REVIEW_FILTERS).optional(),
  ruleCode: z.string().max(60).optional(),
  result: z.enum(['fail', 'review', 'pass']).optional(),
  /** With result=review: "pending" = nobody reviewed the chat yet, "done" = a person reviewed it. */
  reviewState: z.enum(['pending', 'done']).optional(),
});
type Q = z.infer<typeof query>;

function checkRange(q: Q) {
  const days = (Date.parse(q.to) - Date.parse(q.from)) / 86_400_000;
  if (!(days >= 0) || days > 366) throw new HttpError(422, 'REPORT_RANGE_INVALID');
}

/** WHERE for daily_stats d, with team scope. */
function statsWhere(user: AuthUser, q: Q) {
  const where = ['d.date BETWEEN ?1 AND ?2'];
  const args: unknown[] = [q.from, q.to];
  const add = (sql: string, v: unknown) => {
    args.push(v);
    where.push(sql.replace('?', `?${args.length}`));
  };
  const scope = teamScope(user);
  if (!scope.all) add('d.team_id = ?', scope.teamId ?? '');
  const cur = currencyScope(user);
  if (cur) add('d.team_id IN (SELECT id FROM teams WHERE workspace IN (SELECT value FROM json_each(?)))', JSON.stringify(cur));
  if (q.teamId) add('d.team_id = ?', q.teamId);
  if (q.agentId) add('d.agent_id = ?', q.agentId);
  if (q.workspace) add('d.team_id IN (SELECT id FROM teams WHERE workspace = ?)', q.workspace);
  where.push(`d.agent_id NOT IN (SELECT id FROM agents WHERE kind = 'bot')`);
  if (q.q) {
    const like = `%${q.q}%`;
    args.push(like);
    const n = args.length;
    where.push(`d.agent_id IN (${AGENT_MATCH.replace(/\?/g, `?${n}`)})`);
  }
  return { where: where.join(' AND '), args };
}

const SUMS = `SUM(d.chats) AS chats, SUM(d.pass) AS pass, SUM(d.fail) AS fail, SUM(d.review) AS review, SUM(d.findings) AS findings,
  SUM(d.critical) AS critical, SUM(d.major) AS major, SUM(d.minor) AS minor, SUM(d.ofi) AS ofi, SUM(d.score_sum) AS scoreSum,
  SUM(d.sop_checks) AS sopChecks, SUM(d.sop_violations) AS sopViolations`;

const n0 = (v: number | null | undefined) => Number(v) || 0;
type Sums = Record<'chats' | 'pass' | 'fail' | 'review' | 'findings' | 'critical' | 'major' | 'minor' | 'ofi' | 'scoreSum' | 'sopChecks' | 'sopViolations', number | null>;
function derive(r: Sums) {
  const n = (v: number | null) => v ?? 0;
  const evaluated = n(r.pass) + n(r.fail) + n(r.review);
  return {
    chats: n(r.chats),
    pass: n(r.pass),
    fail: n(r.fail),
    review: n(r.review),
    passRate: evaluated ? n(r.pass) / evaluated : null,
    avgScore: evaluated ? n(r.scoreSum) / evaluated : null,
    findings: n(r.findings),
    critical: n(r.critical),
    major: n(r.major),
    minor: n(r.minor),
    ofi: n(r.ofi),
    sopCompliance: n(r.sopChecks) ? 1 - n(r.sopViolations) / n(r.sopChecks) : null,
  };
}
/**
 * The review numbers, the same in every report: Total found = Pending review + Confirmed + Rejected
 * (Reviewed = Confirmed + Rejected). Critical / Major / Minor count confirmed mistakes.
 */
const REVIEW_COLUMNS: Column[] = [
  { key: 'found', label: 'Total found', kind: 'int' },
  { key: 'pending', label: 'Pending review', kind: 'int' },
  { key: 'reviewed', label: 'Reviewed', kind: 'int' },
  { key: 'confirmed', label: 'Confirmed', kind: 'int' },
  { key: 'rejected', label: 'Rejected', kind: 'int' },
  { key: 'accuracy', label: 'Accuracy', kind: 'pct' },
  { key: 'critical', label: 'Critical', kind: 'int' },
  { key: 'major', label: 'Major', kind: 'int' },
  { key: 'minor', label: 'Minor', kind: 'int' },
];
const METRIC_COLUMNS: Column[] = [
  { key: 'chats', label: 'Chats checked', kind: 'int' },
  ...REVIEW_COLUMNS,
  { key: 'per100', label: 'Mistakes / 100 chats', kind: 'dec2' },
  // The rule engine's own verdict (before any review), kept at the end.
  { key: 'passRate', label: 'Pass rate (auto)', kind: 'pct' },
  { key: 'fail', label: 'Failed chats (auto)', kind: 'int' },
  { key: 'avgScore', label: 'Avg score (auto)', kind: 'score' },
  { key: 'sopCompliance', label: 'SOP compliance (auto)', kind: 'pct' },
];
interface ReviewCounts {
  found: number;
  pending: number;
  reviewed: number;
  confirmed: number;
  rejected: number;
  accuracy: number | null;
  critical: number;
  major: number;
  minor: number;
}
const noCounts = (): ReviewCounts => ({ found: 0, pending: 0, reviewed: 0, confirmed: 0, rejected: 0, accuracy: null, critical: 0, major: 0, minor: 0 });

const TITLES: Record<ReportType, string> = {
  daily: 'QA summary',
  weekly: 'Weekly QA summary',
  monthly: 'Monthly QA summary',
  agent: 'Agent performance',
  team: 'Team performance',
  category: 'Mistakes by category',
  sop: 'SOP compliance by rule',
  critical: 'Critical findings',
  repeat: 'Repeat mistakes',
  reading: 'Reading check',
};

async function ruleTitles(db: D1Database, codes: string[]): Promise<Map<string, { title: string; severity: string; doc: string | null }>> {
  const m = new Map<string, { title: string; severity: string; doc: string | null }>();
  if (!codes.length) return m;
  const { results } = await db
    .prepare(
      `SELECT r.rule_code, r.title, r.default_severity, d.code AS doc FROM sop_rules r LEFT JOIN sop_versions v ON v.id = r.version_id
         LEFT JOIN sop_documents d ON d.id = v.document_id WHERE r.rule_code IN (${codes.map((_, i) => `?${i + 1}`).join(',')}) ORDER BY r.created_at`,
    )
    .bind(...codes)
    .all<{ rule_code: string; title: string; default_severity: string; doc: string | null }>();
  for (const r of results) m.set(r.rule_code, { title: r.title, severity: r.default_severity, doc: r.doc }); // latest version wins
  // Mistakes added by hand (MANUAL-…): their subject is the title.
  const manual = codes.filter((c) => c.startsWith('MANUAL-') && !m.has(c));
  if (manual.length) {
    const { results: subj } = await db
      .prepare(
        `SELECT f.rule_code, mf.subject FROM manual_findings mf JOIN qa_findings f ON f.id = mf.finding_id
          WHERE f.rule_code IN (${manual.map((_, i) => `?${i + 1}`).join(',')}) GROUP BY f.rule_code`,
      )
      .bind(...manual)
      .all<{ rule_code: string; subject: string }>();
    for (const r of subj) m.set(r.rule_code, { title: `${r.subject} (added by hand)`, severity: 'minor', doc: null });
  }
  return m;
}

// The team is the one the agent was in when the chat was checked (s.team_id), else the current one.
const FINDINGS_FROM = `qa_findings f JOIN chat_sessions s ON s.id = f.session_id JOIN agents a ON a.id = s.agent_id LEFT JOIN teams t ON t.id = COALESCE(s.team_id, a.team_id)`;
const LATEST_DECISION = `(SELECT r.decision FROM qa_reviews r WHERE r.finding_id = f.id AND r.decision IN ('confirmed','rejected') ORDER BY r.created_at DESC, r.id DESC LIMIT 1)`;
/** The severity a reviewer set last, else the rule engine's. */
const SEVERITY_NOW = `COALESCE((SELECT r.new_severity FROM qa_reviews r WHERE r.finding_id = f.id AND r.decision = 'severity_changed' ORDER BY r.created_at DESC LIMIT 1), f.severity)`;

/** WHERE over FINDINGS_FROM: period, team scope and every report filter. */
function findingsWhere(user: AuthUser, q: Q & Drill) {
  const where = ['s.conversation_date BETWEEN ?1 AND ?2'];
  const args: unknown[] = [q.from, q.to];
  const add = (sql: string, v: unknown) => {
    args.push(v);
    where.push(sql.replace('?', `?${args.length}`));
  };
  const scope = teamScope(user);
  if (!scope.all) add('COALESCE(s.team_id, a.team_id) = ?', scope.teamId ?? '');
  const cur = currencyScope(user);
  if (cur) add('s.workspace IN (SELECT value FROM json_each(?))', JSON.stringify(cur));
  if (q.teamId) add('COALESCE(s.team_id, a.team_id) = ?', q.teamId);
  if (q.agentId) add('s.agent_id = ?', q.agentId);
  if (q.workspace) add('COALESCE(s.team_id, a.team_id) IN (SELECT id FROM teams WHERE workspace = ?)', q.workspace);
  where.push(`a.kind <> 'bot'`);
  if (q.q) {
    args.push(`%${q.q}%`);
    const n = args.length;
    where.push(`s.agent_id IN (${AGENT_MATCH.replace(/\?/g, `?${n}`)})`);
  }
  if (q.ruleCode) add('f.rule_code = ?', q.ruleCode);
  if (q.category) add('f.category = ?', q.category);
  if (q.severity) add(`${SEVERITY_NOW} = ?`, q.severity);
  const result = (q as { result?: string }).result;
  if (result) add('s.qa_status = ?', result);
  const rs = (q as { reviewState?: string }).reviewState;
  if (rs === 'pending') where.push(`s.reviewed_at IS NULL AND s.human_status IS NULL`);
  else if (rs === 'done') where.push(`(s.reviewed_at IS NOT NULL OR s.human_status IS NOT NULL)`);
  const review = (q as { review?: string }).review;
  if (review === 'not_reviewed') where.push(`${LATEST_DECISION} IS NULL`);
  else if (review === 'reviewed') where.push(`${LATEST_DECISION} IS NOT NULL`);
  else if (review) add(`${LATEST_DECISION} = ?`, review);
  return { where: where.join(' AND '), args };
}

/** Message-level findings for a period (critical report and every drill-down). */
async function findings(db: D1Database, user: AuthUser, q: Q & Drill, limit = 500) {
  const { where: w, args } = findingsWhere(user, q);
  const where = [w];
  const { results } = await db
    .prepare(
      `SELECT f.id, f.session_id AS chatId, f.message_seq AS seq, f.rule_code AS ruleCode, f.category, f.severity, f.finding_type AS findingType,
              f.reason, f.matched_text AS matchedText, f.sop_defined AS sopDefined, s.external_chat_id AS externalChatId, s.conversation_date AS date,
              s.workspace, a.name AS agent, t.name AS team,
              (SELECT r.decision FROM qa_reviews r WHERE r.finding_id = f.id AND r.decision IN ('confirmed','rejected') ORDER BY r.created_at DESC LIMIT 1) AS humanDecision,
              (SELECT r.new_severity FROM qa_reviews r WHERE r.finding_id = f.id AND r.decision = 'severity_changed' ORDER BY r.created_at DESC LIMIT 1) AS humanSeverity
         FROM ${FINDINGS_FROM}
        WHERE ${where.join(' AND ')}
        ORDER BY s.conversation_date DESC, s.ended_at DESC, f.message_seq LIMIT ${limit + 1}`,
    )
    .bind(...args)
    .all<Record<string, unknown>>();
  return { rows: results.slice(0, limit), truncated: results.length > limit };
}

const FINDING_COLUMNS: Column[] = [
  { key: 'date', label: 'Date', kind: 'date' },
  { key: 'agent', label: 'Agent', kind: 'text' },
  { key: 'chat', label: 'Chat / message', kind: 'chat' },
  { key: 'ruleCode', label: 'Rule', kind: 'text' },
  { key: 'severityLabel', label: 'Severity', kind: 'text' },
  { key: 'categoryLabel', label: 'Category', kind: 'text' },
  { key: 'reason', label: 'What was found', kind: 'text' },
  { key: 'matchedText', label: 'Quoted text', kind: 'text' },
  { key: 'human', label: 'Status', kind: 'text' },
];
const SEV_LABEL: Record<string, string> = { critical: 'Critical', major: 'Major', minor: 'Minor', opportunity_for_improvement: 'Opportunity' };
function findingRow(f: Record<string, unknown>) {
  const hs = f.humanSeverity ? ` → ${SEV_LABEL[String(f.humanSeverity)]}` : '';
  return {
    ...f,
    chat: { chatId: f.chatId, seq: f.seq, label: `${String(f.externalChatId).slice(0, 14)} #${f.seq}` },
    severityLabel: `${SEV_LABEL[String(f.severity)] ?? f.severity}${hs}`,
    categoryLabel: CATEGORY_LABELS[String(f.category)] ?? f.category,
    human: f.humanDecision === 'rejected' ? 'Rejected' : f.humanDecision === 'confirmed' ? `Confirmed${hs}` : hs ? `Pending · severity changed${hs}` : 'Pending',
    sopDefined: f.sopDefined === 1,
  };
}

reportRoutes.get('/findings', requirePermission('chats.view'), async (c) => {
  const user = mustUser(c.get('user'));
  const q = query.parse(c.req.query());
  checkRange(q);
  const r = await findings(c.env.DB, user, q);
  // With a chat filter (Reviewed, Pending review, Failed …): how many chats match, findings or not, so the
  // pop-up matches the number that was clicked (a reviewed chat can have no findings left).
  let chatCount: number | null = null;
  if (q.reviewState || q.result) {
    const sw = findingsWhere(user, { ...q, ruleCode: undefined, category: undefined, severity: undefined, review: undefined });
    chatCount =
      (
        await c.env.DB.prepare(
          `SELECT COUNT(*) AS n FROM chat_sessions s JOIN agents a ON a.id = s.agent_id LEFT JOIN teams t ON t.id = COALESCE(s.team_id, a.team_id) WHERE ${sw.where}`,
        )
          .bind(...sw.args)
          .first<{ n: number }>()
      )?.n ?? null;
  }
  return c.json({ columns: FINDING_COLUMNS, rows: r.rows.map(findingRow), truncated: r.truncated, chatCount });
});

/** Choices for the report filters: SOP rules, mistake categories and currencies. */
/**
 * Reading check of one day, by agent: how many chats of each agent the QA system read (GMT+8 day the chat
 * ended), to compare with ICX Genie's own agent report and find which agents' chats are missing.
 */
reportRoutes.get('/reading-agents', requirePermission('chats.view'), async (c) => {
  const user = mustUser(c.get('user'));
  const date = String(c.req.query('date') ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(422, 'BAD_DATE');
  const ws = c.req.query('workspace') || null;
  const cur = currencyScope(user);
  const keys = (await getReaderConfig(c.env.DB)).workspaces.map((w) => w.key).filter((k) => (!cur || cur.includes(k)) && (!ws || ws === k));
  const { results } = await c.env.DB
    .prepare(
      `SELECT a.name AS agent, a.real_name AS realName, a.agent_code AS code, COALESCE(t.name, '') AS team, s.workspace AS currency,
              COUNT(*) AS chats, MIN(s.ended_at) AS first, MAX(s.ended_at) AS last
         FROM chat_sessions s JOIN agents a ON a.id = s.agent_id LEFT JOIN teams t ON t.id = a.team_id
        WHERE s.source = 'icx' AND s.conversation_date = ?1 AND a.kind <> 'bot' AND s.workspace IN (SELECT value FROM json_each(?2))
        GROUP BY a.id, s.workspace ORDER BY s.workspace, a.name`,
    )
    .bind(date, JSON.stringify(keys))
    .all<{ agent: string; realName: string | null; code: string | null; team: string; currency: string; chats: number; first: string; last: string }>();
  return c.json({ date, agents: results, total: results.reduce((n, r) => n + r.chats, 0) });
});

reportRoutes.get('/options', async (c) => {
  const db = c.env.DB;
  const cur = currencyScope(mustUser(c.get('user')));
  const [rules, cats, ws] = await Promise.all([
    db.prepare(`SELECT DISTINCT rule_code AS code FROM qa_findings ORDER BY rule_code LIMIT 90`).all<{ code: string }>(),
    db.prepare(`SELECT DISTINCT category FROM qa_findings ORDER BY category LIMIT 100`).all<{ category: string }>(),
    db.prepare(`SELECT DISTINCT workspace FROM teams WHERE workspace IS NOT NULL ORDER BY workspace`).all<{ workspace: string }>(),
  ]);
  const titles = await ruleTitles(db, rules.results.map((r) => r.code));
  return c.json({
    rules: rules.results.map((r) => ({ code: r.code, title: titles.get(r.code)?.title ?? '' })),
    categories: cats.results.map((r) => ({ id: r.category, label: CATEGORY_LABELS[r.category] ?? r.category })),
    currencies: ws.results.map((r) => r.workspace).filter((w) => !cur || cur.includes(w)),
  });
});


/**
 * QA mistake report (the page "QA mistake report" builds a downloadable HTML report from this).
 * Mistakes = findings whose latest review is "confirmed"; rejected ones are listed with the reason.
 * Chats checked come from daily_stats. The previous period of the same length gives the ▲▼ comparison.
 */
const qaReportQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  workspace: z.string().max(16).optional(),
  /** Period to compare with (default: the same number of days just before). */
  prevFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  prevTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
const QA_REPORT_MAX_FINDINGS = 5000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

reportRoutes.get('/qa-report', requirePermission('chats.view'), async (c) => {
  const user = mustUser(c.get('user'));
  const q = qaReportQuery.parse(c.req.query());
  const days = Math.round((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000) + 1;
  if (!(days >= 1) || days > 366) throw new HttpError(422, 'REPORT_RANGE_INVALID');
  const prev =
    q.prevFrom && q.prevTo && q.prevFrom <= q.prevTo && q.prevTo < q.from
      ? { from: q.prevFrom, to: q.prevTo }
      : { from: isoDay(Date.parse(q.from) - days * 86_400_000), to: isoDay(Date.parse(q.from) - 86_400_000) };
  const db = c.env.DB;

  // Scope (own team, own currencies) and the currency filter, on a team id expression.
  const scopeSql = (teamExpr: string, first: number) => {
    const where: string[] = [];
    const args: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      args.push(v);
      where.push(sql.replace('?', `?${first + args.length - 1}`));
    };
    const scope = teamScope(user);
    if (!scope.all) add(`${teamExpr} = ?`, scope.teamId ?? '');
    const cur = currencyScope(user);
    if (cur) add(`${teamExpr} IN (SELECT id FROM teams WHERE workspace IN (SELECT value FROM json_each(?)))`, JSON.stringify(cur));
    if (q.workspace) add(`${teamExpr} IN (SELECT id FROM teams WHERE workspace = ?)`, q.workspace);
    return { sql: where.length ? ` AND ${where.join(' AND ')}` : '', args };
  };

  const statsScope = scopeSql('d.team_id', 3);
  const chatsStmt = (from: string, to: string, byDay: boolean) =>
    db
      .prepare(
        `SELECT ${byDay ? 'd.date AS date, ' : ''}d.agent_id AS agentId, d.team_id AS teamId, SUM(d.chats) AS n
           FROM daily_stats d JOIN agents a ON a.id = d.agent_id
          WHERE d.date BETWEEN ?1 AND ?2 AND a.kind <> 'bot'${statsScope.sql}
          GROUP BY ${byDay ? 'd.date, ' : ''}d.agent_id, d.team_id`,
      )
      .bind(from, to, ...statsScope.args);

  const fScope = scopeSql('COALESCE(s.team_id, a.team_id)', 3);
  // Latest confirm / reject decision of each finding (reviews are few; findings are many).
  const decided = `qa_reviews rv JOIN qa_findings f ON f.id = rv.finding_id JOIN chat_sessions s ON s.id = f.session_id JOIN agents a ON a.id = s.agent_id
    WHERE rv.decision IN ('confirmed','rejected')
      AND NOT EXISTS (SELECT 1 FROM qa_reviews r2 WHERE r2.finding_id = rv.finding_id AND r2.decision IN ('confirmed','rejected')
                       AND (r2.created_at > rv.created_at OR (r2.created_at = rv.created_at AND r2.id > rv.id)))
      AND s.conversation_date BETWEEN ?1 AND ?2 AND a.kind <> 'bot'${fScope.sql}`;
  const findingsStmt = db
    .prepare(
      `SELECT f.id, s.conversation_date AS date, s.agent_id AS agentId, COALESCE(s.team_id, a.team_id) AS teamId, s.workspace, s.brand,
              f.rule_code AS ruleCode, f.severity, f.category, f.reason, f.session_id AS chatId, f.message_seq AS seq,
              rv.decision, rv.comment, u.name AS reviewer, rv.created_at AS reviewedAt,
              (SELECT r.new_severity FROM qa_reviews r WHERE r.finding_id = f.id AND r.decision = 'severity_changed' ORDER BY r.created_at DESC LIMIT 1) AS humanSeverity
         FROM ${decided.replace('WHERE', 'LEFT JOIN users u ON u.id = rv.reviewer_id WHERE')}
        ORDER BY s.conversation_date DESC, s.ended_at DESC, f.message_seq LIMIT ${QA_REPORT_MAX_FINDINGS + 1}`,
    )
    .bind(q.from, q.to, ...fScope.args);
  const prevStmt = db
    .prepare(
      `SELECT s.agent_id AS agentId, COALESCE(s.team_id, a.team_id) AS teamId,
              SUM(rv.decision = 'confirmed') AS confirmed, SUM(rv.decision = 'rejected') AS rejected,
              COUNT(DISTINCT CASE WHEN rv.decision = 'confirmed' THEN s.id END) AS chatsWithMistake
         FROM ${decided} GROUP BY s.agent_id, COALESCE(s.team_id, a.team_id)`,
    )
    .bind(prev.from, prev.to, ...fScope.args);
  // Findings nobody has confirmed or rejected yet.
  const pendingStmt = db
    .prepare(
      // Pending findings by day, agent, rule, brand and severity: every table of the report shows them.
      `SELECT s.conversation_date AS date, s.agent_id AS agentId, COALESCE(s.team_id, a.team_id) AS teamId, f.rule_code AS ruleCode,
              s.brand, ${SEVERITY_NOW} AS severity, COUNT(*) AS n
         FROM qa_findings f JOIN chat_sessions s ON s.id = f.session_id JOIN agents a ON a.id = s.agent_id
        WHERE s.conversation_date BETWEEN ?1 AND ?2 AND a.kind <> 'bot'${fScope.sql}
          AND NOT EXISTS (SELECT 1 FROM qa_reviews r WHERE r.finding_id = f.id AND r.decision IN ('confirmed','rejected'))
        GROUP BY date, agentId, teamId, ruleCode, s.brand, severity`,
    )
    .bind(q.from, q.to, ...fScope.args);

  // Chats per agent and brand: every brand of the period is listed in "Mistakes by brand", also without mistakes.
  const brandsStmt = db
    .prepare(
      `SELECT s.agent_id AS agentId, s.brand, COUNT(*) AS n
         FROM chat_sessions s JOIN agents a ON a.id = s.agent_id
        WHERE s.conversation_date BETWEEN ?1 AND ?2 AND a.kind <> 'bot' AND s.brand IS NOT NULL AND s.brand <> ''${fScope.sql}
        GROUP BY s.agent_id, s.brand`,
    )
    .bind(q.from, q.to, ...fScope.args);

  const [chats, prevChats, found, prevFound, pending] = await db.batch<Record<string, unknown>>([
    chatsStmt(q.from, q.to, true),
    chatsStmt(prev.from, prev.to, false),
    findingsStmt,
    prevStmt,
    pendingStmt,
  ]);
  // Asked on its own: if it is too heavy for a long period, the report still comes (brands without chat counts).
  let brandChats: { results?: Record<string, unknown>[] } | null = null;
  try {
    brandChats = await brandsStmt.all<Record<string, unknown>>();
  } catch (e) {
    console.error(JSON.stringify({ where: 'qa-report brand chats', error: (e as Error).message }));
  }
  const rows = (found!.results ?? []).slice(0, QA_REPORT_MAX_FINDINGS);
  const titles = await ruleTitles(db, [...new Set([...rows.map((r) => String(r.ruleCode)), ...(pending!.results as { ruleCode?: string }[]).map((r) => String(r.ruleCode))])]);

  const agentIds = new Set<string>();
  const teamIds = new Set<string>();
  for (const set of [chats, prevChats, found, prevFound, pending])
    for (const r of set!.results ?? []) {
      if (r.agentId) agentIds.add(String(r.agentId));
      if (r.teamId) teamIds.add(String(r.teamId));
    }
  const inList = (n: number) => Array.from({ length: n }, (_, i) => `?${i + 1}`).join(',');
  const agents = agentIds.size
    ? (await db.prepare(`SELECT id, COALESCE(NULLIF(real_name, ''), name) AS name, name AS icxName, agent_code AS code, agent_type AS agentType FROM agents WHERE id IN (${inList(agentIds.size)})`).bind(...agentIds).all()).results
    : [];
  const teams = teamIds.size
    ? (
        await db
          .prepare(`SELECT id, name, workspace, brand, team_type AS teamType FROM teams WHERE id IN (${inList(teamIds.size)})`)
          .bind(...teamIds)
          .all()
      ).results
    : [];

  return c.json({
    range: { from: q.from, to: q.to },
    prev,
    workspace: q.workspace ?? null,
    generatedAt: new Date().toISOString(),
    agents,
    teams,
    chats: chats!.results,
    prevChats: prevChats!.results,
    prevFindings: prevFound!.results,
    pending: pending!.results,
    ruleTitles: Object.fromEntries([...titles].map(([k, v]) => [k, v.title])),
    ...(brandChats?.results ? { brandChats: brandChats.results } : {}),
    findings: rows.map((r) => {
      const t = titles.get(String(r.ruleCode));
      return { ...r, title: t?.title ?? String(r.ruleCode), severity: r.humanSeverity ?? r.severity, categoryLabel: CATEGORY_LABELS[String(r.category)] ?? r.category };
    }),
    truncated: (found!.results ?? []).length > QA_REPORT_MAX_FINDINGS,
  });
});

reportRoutes.get('/:type', async (c) => {
  const user = mustUser(c.get('user'));
  const type = z.enum(REPORT_TYPES).parse(c.req.param('type'));
  if (!canSee(user, type)) throw new HttpError(403, 'FORBIDDEN');
  const q = query.parse(c.req.query());
  checkRange(q);
  const db = c.env.DB;
  const { where, args } = statsWhere(user, q);
  let columns: Column[] = [];
  let rows: Record<string, unknown>[] = [];
  let totals: Record<string, unknown> | null = null;
  let note: string | null = null;
  let truncated = false;
  let search: unknown = null;

  const totalRow = async () => derive((await db.prepare(`SELECT ${SUMS} FROM daily_stats d WHERE ${where}`).bind(...args).first<Sums>())!);
  /** Total found / pending / confirmed / rejected (and confirmed by severity) of the findings, grouped like the rows. */
  const reviewCounts = async (groupBy: string) => {
    const fw = findingsWhere(user, { ...q, review: undefined } as never);
    const { results } = await db
      .prepare(
        `SELECT k, st, sv, COUNT(*) AS n FROM (
           SELECT ${groupBy} AS k, COALESCE(${LATEST_DECISION}, 'pending') AS st, ${SEVERITY_NOW} AS sv FROM ${FINDINGS_FROM} WHERE ${fw.where}
         ) GROUP BY k, st, sv`,
      )
      .bind(...fw.args)
      .all<{ k: string | null; st: string; sv: string; n: number }>();
    const m = new Map<string, ReviewCounts>();
    const total = noCounts();
    const addTo = (c: ReviewCounts, r: { st: string; sv: string; n: number }) => {
      c.found += r.n;
      if (r.st === 'confirmed') {
        c.confirmed += r.n;
        if (r.sv === 'critical' || r.sv === 'major' || r.sv === 'minor') c[r.sv] += r.n;
      } else if (r.st === 'rejected') c.rejected += r.n;
      else c.pending += r.n;
      c.reviewed = c.confirmed + c.rejected;
      c.accuracy = c.reviewed ? c.confirmed / c.reviewed : null;
    };
    for (const r of results) {
      const key = String(r.k);
      if (!m.has(key)) m.set(key, noCounts());
      addTo(m.get(key)!, r);
      addTo(total, r);
    }
    return { get: (k: unknown) => m.get(String(k)) ?? noCounts(), total, keys: () => [...m.keys()] };
  };
  const per100 = (c: ReviewCounts, chats: number) => (chats ? (c.confirmed / chats) * 100 : null);

  if (type === 'daily' || type === 'weekly' || type === 'monthly') {
    const period = type === 'daily' ? 'd.date' : type === 'weekly' ? `date(d.date, '-6 days', 'weekday 1')` : 'substr(d.date, 1, 7)';
    const { results } = await db.prepare(`SELECT ${period} AS period, ${SUMS} FROM daily_stats d WHERE ${where} GROUP BY 1 ORDER BY 1 DESC`).bind(...args).all<Sums & { period: string }>();
    columns = [{ key: 'period', label: type === 'daily' ? 'Date' : type === 'weekly' ? 'Week of (Mon)' : 'Month', kind: 'text' }, ...METRIC_COLUMNS];
    const split = await reviewCounts(
      type === 'daily' ? 's.conversation_date' : type === 'weekly' ? `date(s.conversation_date, '-6 days', 'weekday 1')` : 'substr(s.conversation_date, 1, 7)',
    );
    rows = results.map((r) => {
      const range =
        type === 'daily'
          ? { from: r.period, to: r.period }
          : type === 'weekly'
            ? { from: r.period, to: new Date(Date.parse(r.period) + 6 * 86_400_000).toISOString().slice(0, 10) }
            : { from: `${r.period}-01`, to: new Date(Date.UTC(Number(r.period.slice(0, 4)), Number(r.period.slice(5, 7)), 0)).toISOString().slice(0, 10) };
      const rc = split.get(r.period);
      return { period: r.period, ...derive(r), ...rc, per100: per100(rc, n0(r.chats)), drill: { from: range.from < q.from ? q.from : range.from, to: range.to > q.to ? q.to : range.to } };
    });
    const t = await totalRow();
    totals = { period: 'Total', ...t, ...split.total, per100: per100(split.total, t.chats) };
  } else if (type === 'agent' || type === 'team') {
    const sql =
      type === 'agent'
        ? `SELECT d.agent_id AS id, a.name, a.agent_code AS code, t.name AS team, ${SUMS} FROM daily_stats d JOIN agents a ON a.id = d.agent_id
             LEFT JOIN teams t ON t.id = a.team_id WHERE ${where} GROUP BY d.agent_id ORDER BY SUM(d.chats) DESC`
        : `SELECT d.team_id AS id, COALESCE(t.name, CASE WHEN d.team_id IS NULL THEN 'No team' ELSE 'Deleted team' END) AS name, COUNT(DISTINCT d.agent_id) AS agents, ${SUMS} FROM daily_stats d
             LEFT JOIN teams t ON t.id = d.team_id WHERE ${where} GROUP BY d.team_id ORDER BY SUM(d.chats) DESC`;
    const { results } = await db.prepare(sql).bind(...args).all<Sums & { id: string | null; name: string; code?: string; team?: string | null; agents?: number }>();
    columns =
      type === 'agent'
        ? [{ key: 'name', label: 'Agent', kind: 'text' }, { key: 'code', label: 'Agent ID', kind: 'text' }, { key: 'team', label: 'Team', kind: 'text' }, ...METRIC_COLUMNS]
        : [{ key: 'name', label: 'Team', kind: 'text' }, { key: 'agents', label: 'Agents', kind: 'int' }, ...METRIC_COLUMNS];
    const split = await reviewCounts(type === 'agent' ? 's.agent_id' : 'COALESCE(s.team_id, a.team_id)');
    rows = results.map((r) => ({
      name: r.name,
      code: r.code,
      team: r.team ?? '—',
      agents: r.agents,
      ...derive(r),
      ...split.get(r.id),
      per100: per100(split.get(r.id), n0(r.chats)),
      drill: type === 'agent' ? { agentId: r.id } : r.id ? { teamId: r.id } : undefined,
    }));
    const t = await totalRow();
    totals = { name: 'Total', ...t, ...split.total, per100: per100(split.total, t.chats) };
  } else if (type === 'category') {
    const fw = findingsWhere(user, { ...q, review: undefined } as never);
    const [rc, { results: ag }] = await Promise.all([
      reviewCounts('f.category'),
      db.prepare(`SELECT f.category, COUNT(DISTINCT s.agent_id) AS agents FROM ${FINDINGS_FROM} WHERE ${fw.where} GROUP BY f.category`).bind(...fw.args).all<{ category: string; agents: number }>(),
    ]);
    const agentsOf = new Map(ag.map((r) => [r.category, r.agents]));
    const conf = rc.total.confirmed;
    columns = [
      { key: 'label', label: 'Category', kind: 'text' },
      ...REVIEW_COLUMNS,
      { key: 'share', label: 'Share of confirmed', kind: 'pct' },
      { key: 'agents', label: 'Agents involved', kind: 'int' },
    ];
    rows = rc
      .keys()
      .map((k) => ({ label: CATEGORY_LABELS[k] ?? k, ...rc.get(k), share: conf ? rc.get(k).confirmed / conf : null, agents: agentsOf.get(k) ?? 0, drill: { category: k } }))
      .sort((x, y) => y.confirmed - x.confirmed || y.found - x.found);
    totals = { label: 'Total', ...rc.total, share: conf ? 1 : null };
  } else if (type === 'sop') {
    const fw = findingsWhere(user, { ...q, review: undefined } as never);
    const [rc, { results: ag }] = await Promise.all([
      reviewCounts('f.rule_code'),
      db.prepare(`SELECT f.rule_code AS ruleCode, COUNT(DISTINCT s.agent_id) AS agents FROM ${FINDINGS_FROM} WHERE ${fw.where} GROUP BY f.rule_code`).bind(...fw.args).all<{ ruleCode: string; agents: number }>(),
    ]);
    const agentsOf = new Map(ag.map((r) => [r.ruleCode, r.agents]));
    const titles = await ruleTitles(db, rc.keys());
    const t = await totalRow();
    columns = [
      { key: 'ruleCode', label: 'Rule', kind: 'text' },
      { key: 'title', label: 'Title', kind: 'text' },
      { key: 'doc', label: 'SOP', kind: 'text' },
      { key: 'severityLabel', label: 'Severity', kind: 'text' },
      // One rule has one severity: no Critical / Major / Minor split here.
      ...REVIEW_COLUMNS.filter((x) => !['critical', 'major', 'minor'].includes(x.key)),
      { key: 'agents', label: 'Agents', kind: 'int' },
      { key: 'per100', label: 'Mistakes / 100 chats', kind: 'dec2' },
    ];
    rows = rc
      .keys()
      .map((k) => {
        const info = titles.get(k);
        return {
          ruleCode: k,
          title: info?.title ?? '—',
          doc: info?.doc ?? (k.startsWith('GEN-') ? 'Not Defined in SOP' : k.startsWith('MANUAL-') ? 'Added by hand' : '—'),
          severityLabel: info ? SEV_LABEL[info.severity] : '—',
          ...rc.get(k),
          agents: agentsOf.get(k) ?? 0,
          per100: per100(rc.get(k), t.chats),
          drill: { ruleCode: k },
        };
      })
      .sort((x, y) => y.confirmed - x.confirmed || y.found - x.found);
    totals = { ruleCode: 'Total', ...rc.total, per100: per100(rc.total, t.chats) };
    note = `SOP compliance (auto, before review) for the period: ${t.sopCompliance == null ? '—' : `${(t.sopCompliance * 100).toFixed(1)}%`} of ${t.chats} checked chats had no SOP violation.`;
  } else if (type === 'critical') {
    const r = await findings(db, user, { ...q, severity: 'critical' });
    columns = FINDING_COLUMNS;
    rows = r.rows.map(findingRow);
    truncated = r.truncated;
    const fw = findingsWhere(user, { ...q, severity: 'critical', review: undefined } as never);
    const { results: cr } = await db
      .prepare(`SELECT COALESCE(${LATEST_DECISION}, 'pending') AS st, COUNT(*) AS n FROM ${FINDINGS_FROM} WHERE ${fw.where} GROUP BY st`)
      .bind(...fw.args)
      .all<{ st: string; n: number }>();
    const cnt = (st: string) => cr.find((x) => x.st === st)?.n ?? 0;
    const conf = cnt('confirmed');
    const rej = cnt('rejected');
    totals = { summaryOnly: true, found: conf + rej + cnt('pending'), pending: cnt('pending'), reviewed: conf + rej, confirmed: conf, rejected: rej, accuracy: conf + rej ? conf / (conf + rej) : null, critical: conf, major: 0, minor: 0 };
    note = 'Critical findings (severity now: a reviewer’s change counts). Status: Pending until a reviewer confirms or rejects.';
  } else if (type === 'repeat') {
    const threshold = (await getQaThresholds(db)).repeatMistakeThreshold;
    const fw = findingsWhere(user, { ...q, review: undefined } as never);
    const rc = await reviewCounts(`s.agent_id || '|' || f.rule_code`);
    const keys = rc.keys().filter((k) => rc.get(k).found >= threshold);
    const ids = [...new Set(keys.map((k) => k.split('|')[0]!))];
    const { results: who } = ids.length
      ? await db
          .prepare(
            `SELECT a.id, a.name, a.agent_code AS code, t.name AS team FROM agents a LEFT JOIN teams t ON t.id = a.team_id WHERE a.id IN (SELECT value FROM json_each(?1))`,
          )
          .bind(JSON.stringify(ids))
          .all<{ id: string; name: string; code: string; team: string | null }>()
      : { results: [] };
    const { results: last } = await db
      .prepare(`SELECT s.agent_id || '|' || f.rule_code AS k, MAX(s.conversation_date) AS d FROM ${FINDINGS_FROM} WHERE ${fw.where} GROUP BY 1`)
      .bind(...fw.args)
      .all<{ k: string; d: string }>();
    const lastOf = new Map(last.map((r) => [r.k, r.d]));
    const whoOf = new Map(who.map((r) => [r.id, r]));
    const titles = await ruleTitles(db, [...new Set(keys.map((k) => k.split('|').slice(1).join('|')))]);
    columns = [
      { key: 'agent', label: 'Agent', kind: 'text' },
      { key: 'team', label: 'Team', kind: 'text' },
      { key: 'ruleCode', label: 'Rule', kind: 'text' },
      { key: 'title', label: 'Title', kind: 'text' },
      ...REVIEW_COLUMNS.filter((x) => !['critical', 'major', 'minor'].includes(x.key)),
      { key: 'lastDate', label: 'Last time', kind: 'date' },
    ];
    rows = keys
      .map((k) => {
        const [agentId, ...rest] = k.split('|');
        const ruleCode = rest.join('|');
        const a = whoOf.get(agentId!);
        return { agent: a?.name ?? agentId, code: a?.code, team: a?.team ?? '—', ruleCode, title: titles.get(ruleCode)?.title ?? '—', ...rc.get(k), lastDate: lastOf.get(k), drill: { agentId, ruleCode } };
      })
      .sort((x, y) => y.confirmed - x.confirmed || y.found - x.found)
      .slice(0, 1000);
    const sum = rows.reduce<ReviewCounts>((t, r) => {
      for (const key of ['found', 'pending', 'confirmed', 'rejected'] as const) t[key] += Number(r[key]);
      t.reviewed = t.confirmed + t.rejected;
      t.accuracy = t.reviewed ? t.confirmed / t.reviewed : null;
      return t;
    }, noCounts());
    totals = { agent: 'Total', ...sum };
    note = `The same agent with the same rule found at least ${threshold} times in the period (threshold in Settings > QA thresholds).`;
  } else if (type === 'reading') {
    const r = await readingCheck(c.env, user, q, (p) => {
      try {
        c.executionCtx.waitUntil(p);
      } catch {
        void p.catch(() => undefined);
      }
    });
    columns = r.columns;
    rows = r.rows;
    totals = r.totals;
    note = r.note;
    search = r.search;
  }

  return c.json({ type, title: TITLES[type], range: { from: q.from, to: q.to }, columns, rows, totals, note, truncated, search, generatedAt: new Date().toISOString() });
});

/** Exports are made in the browser; this records who exported what (reports.export) for the audit trail. */
reportRoutes.post('/exports', requirePermission('reports.export'), async (c) => {
  const user = mustUser(c.get('user'));
  const input = await body(
    c,
    z.object({
      type: z.enum(REPORT_TYPES),
      format: z.enum(['pdf', 'xlsx']),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      filters: z.record(z.string(), z.string().max(100)).default({}),
    }),
  );
  if (!canSee(user, input.type)) throw new HttpError(403, 'FORBIDDEN');
  const id = crypto.randomUUID();
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO qa_reports (id, report_type, period_start, period_end, filters_json, export_format, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`).bind(
      id,
      input.type,
      input.from,
      input.to,
      JSON.stringify(input.filters),
      input.format,
      user.id,
    ),
    auditStatement(c, 'report.exported', 'qa_report', id, { type: input.type, format: input.format, from: input.from, to: input.to }),
  ]);
  return c.json({ id }, 201);
});

reportRoutes.get('/', async (c) => {
  const user = mustUser(c.get('user'));
  // Weekly / monthly stay reachable by link, but are not listed: QA summary covers any dates.
  const LISTED = REPORT_TYPES.filter((t) => t !== 'weekly' && t !== 'monthly');
  return c.json({ types: LISTED.filter((t) => canSee(user, t)).map((t) => ({ type: t, title: TITLES[t] })) });
});

// ---------------------------------------------------------------- reading check

/**
 * Chats per day and currency in ICX Genie (its Conversation Report) next to what the QA system read,
 * so missing chats show up. Read = stored chats (agent-handled, bot-only) + bot-only chats skipped on
 * purpose; Waiting / Failed come from the reading queue. ICX counts days by its own rule, so a few
 * chats around midnight can land on the next day.
 */
async function readingCheck(env: AppEnv['Bindings'], user: AuthUser, q: Q, background: (p: Promise<unknown>) => void) {
  const db = env.DB;
  const days = daysBetween(q.to < q.from ? q.to : q.from, q.to).slice(-31);
  const cfg = await getReaderConfig(db);
  const cur = currencyScope(user);
  const keys = cfg.workspaces.map((w) => w.key).filter((k) => (!cur || cur.includes(k)) && (!q.workspace || q.workspace === k));
  const from = days[0]!;
  const to = days[days.length - 1]!;
  // Only stored ICX counts: the page never waits for ICX. Missing or out-of-date days are asked in the
  // background (and kept ready by the trigger run), so they appear on the next refresh.
  const [icx, stored, queue] = await Promise.all([
    cachedIcxCounts(db, days, keys),
    db
      .prepare(
        `SELECT s.conversation_date AS date, s.workspace, SUM(CASE WHEN a.kind = 'bot' THEN 0 ELSE 1 END) AS agent, SUM(CASE WHEN a.kind = 'bot' THEN 1 ELSE 0 END) AS bot
           FROM chat_sessions s JOIN agents a ON a.id = s.agent_id
          WHERE s.source = 'icx' AND s.conversation_date BETWEEN ?1 AND ?2 AND s.workspace IN (SELECT value FROM json_each(?3))
          GROUP BY 1, 2`,
      )
      .bind(from, to, JSON.stringify(keys))
      .all<{ date: string; workspace: string; agent: number; bot: number }>(),
    db
      .prepare(
        `SELECT date(activity_ms / 1000 + 8 * 3600, 'unixepoch') AS date, workspace_key AS workspace,
                SUM(CASE WHEN status = 'done' AND last_error LIKE 'skipped:%' THEN 1 ELSE 0 END) AS skipped,
                SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS waiting,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
           FROM icx_queue
          WHERE activity_ms >= ?1 AND activity_ms < ?2 AND workspace_key IN (SELECT value FROM json_each(?3))
          GROUP BY 1, 2`,
      )
      .bind(Date.parse(`${from}T00:00:00Z`) - 8 * 3_600_000, Date.parse(`${to}T00:00:00Z`) + 16 * 3_600_000, JSON.stringify(keys))
      .all<{ date: string; workspace: string; skipped: number; waiting: number; failed: number }>(),
  ]);
  if (icx.stale) background(refreshIcxCounts(env, days, keys));
  // Days before the QA system first read a chat were never meant to be read: not counted as missing.
  const started = (
    await db
      // In date order (index), stopping at the first: a MIN() over the whole table grows with every chat.
      .prepare(`SELECT conversation_date AS d FROM chat_sessions INDEXED BY idx_chat_sessions_date_agent WHERE source = 'icx' AND workspace IN (SELECT value FROM json_each(?1)) ORDER BY conversation_date LIMIT 1`)
      .bind(JSON.stringify(keys))
      .first<{ d: string | null }>()
  )?.d;
  const key = (d: string, w: string) => `${d}|${w}`;
  const icxBy = new Map(icx.counts.map((r) => [key(r.date, r.workspace), r]));
  const storedBy = new Map(stored.results.map((r) => [key(r.date, r.workspace), r]));
  const queueBy = new Map(queue.results.map((r) => [key(r.date, r.workspace), r]));
  const today = businessDay();
  const rows: Record<string, unknown>[] = [];
  const sum = { inIcx: 0, icxAgent: 0, icxBot: 0, readAgent: 0, readBot: 0, read: 0, waiting: 0, failed: 0, missing: 0, botNotSeen: 0 };
  // One row per day (all chosen currencies together, like ICX Genie's Conversation Report).
  for (const d of [...days].reverse()) {
    let inIcx: number | null = null;
    let icxAgent = 0;
    let icxBot = 0;
    let readAgent = 0;
    let readBot = 0;
    let waiting = 0;
    let failed = 0;
    let missing = 0;
    let botNotSeen = 0;
    let gapAll = 0;
    let tol = 0;
    for (const w of keys) {
      const i = icxBy.get(key(d, w));
      const s = storedBy.get(key(d, w));
      const qu = queueBy.get(key(d, w));
      const ra = s?.agent ?? 0;
      const rb = (s?.bot ?? 0) + (qu?.skipped ?? 0);
      const wa = qu?.waiting ?? 0;
      const fa = qu?.failed ?? 0;
      readAgent += ra;
      readBot += rb;
      waiting += wa;
      failed += fa;
      if (i) {
        inIcx = (inIcx ?? 0) + i.total;
        icxAgent += i.agent;
        icxBot += i.bot;
        const gap = i.total - ra - rb - wa - fa;
        // A few chats around midnight can be counted on the next day by ICX: small gaps are not missing.
        const tolerance = Math.max(3, Math.round(i.total * 0.005));
        gapAll += gap;
        tol += tolerance;
        // Missing = chats an agent handled that QA has not read (only these are checked). Bot-only chats not
        // seen are shown apart: QA does not need them. Waiting / failed chats are counted as agent chats.
        const agentGap = i.agent - ra - wa - fa;
        const agentTol = Math.max(3, Math.round(i.agent * 0.005));
        // Today is still being read (and ICX counts chats still open): only finished days can miss chats.
        if (d !== today && (!started || d >= started)) {
          if (agentGap > agentTol) missing += agentGap;
          botNotSeen += Math.max(0, i.bot - rb);
        }
      }
    }
    const read = readAgent + readBot;
    if (inIcx == null && !read && !waiting && !failed) continue;
    const result =
      inIcx == null ? 'Asking ICX…' : started && d < started ? 'Before reading started' : d === today ? (gapAll > tol ? `Reading (today): ${fmt(gapAll)} not read yet` : 'Up to date') : missing ? `${fmt(missing)} missing` : waiting ? 'Reading' : 'Complete';
    rows.push({ date: d, inIcx, icxAgent: inIcx == null ? null : icxAgent, icxBot: inIcx == null ? null : icxBot, read, readAgent, readBot, waiting, failed, missing, botNotSeen, result });
    sum.botNotSeen += botNotSeen;
    sum.inIcx += inIcx ?? 0;
    sum.icxAgent += icxAgent;
    sum.icxBot += icxBot;
    sum.read += read;
    sum.readAgent += readAgent;
    sum.readBot += readBot;
    sum.waiting += waiting;
    sum.failed += failed;
    sum.missing += missing;
  }
  const columns: Column[] = [
    { key: 'date', label: 'Date', kind: 'date' },
    { key: 'inIcx', label: 'In ICX', kind: 'int' },
    { key: 'icxAgent', label: 'ICX agent', kind: 'int' },
    { key: 'icxBot', label: 'ICX bot only', kind: 'int' },
    { key: 'read', label: 'Read', kind: 'int' },
    { key: 'readAgent', label: 'Read agent', kind: 'int' },
    { key: 'readBot', label: 'Read bot only', kind: 'int' },
    { key: 'waiting', label: 'Waiting', kind: 'int' },
    { key: 'failed', label: 'Failed', kind: 'int' },
    { key: 'missing', label: 'Missing (agent chats)', kind: 'int' },
    { key: 'botNotSeen', label: 'Bot only not read (not needed)', kind: 'int' },
    { key: 'result', label: 'Result', kind: 'text' },
  ];
  // Is the reading speed enough? Chats a day in ICX (full days only) against what the reader can read.
  const fullDays = new Set(icx.counts.filter((r) => r.date < today).map((r) => r.date)).size;
  const perDay = fullDays ? Math.round(icx.counts.filter((r) => r.date < today).reduce((n, r) => n + r.total, 0) / fullDays) : null;
  const capacity = cfg.sessionsPerRun * 60 * 24;
  const parts = [
    `Reading speed: ${cfg.sessionsPerRun} chats a minute (about ${fmt(capacity)} a day, all currencies).`,
    perDay != null ? `ICX had about ${fmt(perDay)} chats a day in this period${perDay > capacity ? ': more than the reader can read, so chats are being missed' : ''}.` : '',
    icx.error ? `Last problem asking ICX Genie: ${icx.error}` : '',
    icx.stale ? `${icx.stale} day(s) are being asked from ICX Genie in the background: refresh in a minute to see them.` : '',
    started ? `Reading started on ${started}; earlier days are not counted as missing.` : '',
    'ICX counts a chat on its own day; a few chats near midnight can appear on the next day.',
  ];
  // The search for missing chats: running now, and what the last one found (so it is clear whether it works).
  const [runningRow, lastRow, earlierRow] = await Promise.all([
    db.prepare(`SELECT value FROM icx_state WHERE key = 'backfill_job'`).first<{ value: string }>(),
    db.prepare(`SELECT value FROM icx_state WHERE key = 'backfill_last'`).first<{ value: string }>(),
    db.prepare(`SELECT value FROM icx_state WHERE key = 'earlier_chats_scan'`).first<{ value: string }>(),
  ]);
  const parse = (v?: string) => {
    try {
      return v ? (JSON.parse(v) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  return {
    columns,
    rows,
    totals: { date: 'Total', ...sum, currencies: keys, result: sum.missing ? `${fmt(sum.missing)} missing` : '' },
    note: parts.filter(Boolean).join(' '),
    search: { running: parse(runningRow?.value), last: parse(lastRow?.value), earlier: parse(earlierRow?.value) },
  };
}

const fmt = (n: number) => n.toLocaleString('en-US');

