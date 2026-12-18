import { Hono } from 'hono';
import { z } from 'zod';
import { SEVERITIES, customerUsernameFrom, isBotOnlyChat, type ChatMessage, type Severity } from '@icx/shared';
import type { AppEnv, AuthUser } from '../env';
import { currencyScope, mustUser, requireAuth, requirePermission, teamScope } from '../auth/middleware';
import { auditStatement } from '../lib/audit';
import { HttpError, body, nowIso } from '../lib/http';
import { ICX_WEB_ORIGIN, getReaderConfig, icxChatLink } from '../icx/config';
import { enqueueStmt, processNotifications } from '../notify/sync';
import { manualRuleCode, setStmt, subjectList } from '../notify/settings';
import { latestRuleSet, recheckChat, statsStatement } from '../qa/run';
import { hasUnnamedText, rereadNow } from '../icx/sync';
import { reviewChat } from '../qa/ai-review';

/**
 * Chat Monitoring (three-panel view) and Human QA Review.
 *
 *  - The AI result (qa_status, qa_score, qa_findings) is never changed by people.
 *  - Every human action is a new, append-only row in qa_reviews (the audit trail).
 *  - The human verdict on a chat (override) is mirrored in chat_sessions.human_status so lists and
 *    reports can filter on it without reading the review history.
 *  - Team leaders only see chats of agents in their own team.
 */
export const chatRoutes = new Hono<AppEnv>();
chatRoutes.use('*', requireAuth, requirePermission('chats.view'));

const PAGE = 50;

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['pending', 'pass', 'fail', 'review', 'needs_review', 'reviewed', 'overridden', 'critical', 'ai_not_mistake', 'ai_mistake', 'confirmed', 'rejected']).optional(),
  workspace: z.string().trim().max(16).optional(),
  /** Only chats with at least one finding of this severity. */
  severity: z.enum(['critical', 'major', 'minor', 'opportunity_for_improvement']).optional(),
  agentId: z.string().max(64).optional(),
  teamId: z.string().max(64).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Opaque cursor from the previous page: "<ended_at>|<id>". */
  cursor: z.string().max(200).optional(),
});

/** Chats that a human should look at: the engine asked for review, or the chat was sampled; not yet reviewed. */
// Only chats the checks are unsure about; passed chats (even if picked as a random sample) are not listed.
const NEEDS_REVIEW = `(s.qa_status = 'review' AND s.reviewed_at IS NULL)`;

chatRoutes.get('/', async (c) => {
  const user = mustUser(c.get('user'));
  const q = listQuery.parse(c.req.query());
  const where: string[] = [];
  const args: unknown[] = [];
  const arg = (v: unknown) => {
    args.push(v);
    return `?${args.length}`;
  };
  const scope = teamScope(user);
  if (!scope.all) where.push(`a.team_id = ${arg(scope.teamId ?? '')}`);
  const cur = currencyScope(user);
  if (cur) where.push(`s.workspace IN (SELECT value FROM json_each(${arg(JSON.stringify(cur))}))`);
  if (q.teamId) where.push(`a.team_id = ${arg(q.teamId)}`);
  if (q.agentId) where.push(`s.agent_id = ${arg(q.agentId)}`);
  if (q.workspace) where.push(`s.workspace = ${arg(q.workspace)}`);
  if (q.severity) where.push(`EXISTS (SELECT 1 FROM qa_findings f WHERE f.session_id = s.id AND f.severity = ${arg(q.severity)})`);
  if (q.from) where.push(`s.ended_at >= ${arg(`${q.from}T00:00:00`)}`);
  if (q.to) where.push(`s.ended_at < ${arg(nextDay(q.to))}`);
  if (q.q) {
    const exact = arg(q.q);
    const like = arg(`%${q.q}%`);
    where.push(`(s.external_chat_id = ${exact} OR a.agent_code = ${exact} OR a.name LIKE ${like} OR s.customer_username LIKE ${like})`);
  }
  switch (q.status) {
    case 'pending':
    case 'pass':
    case 'fail':
    case 'review':
      where.push(`s.qa_status = ${arg(q.status)}`);
      break;
    case 'needs_review':
      where.push(NEEDS_REVIEW);
      break;
    case 'reviewed':
      where.push(`s.reviewed_at IS NOT NULL`);
      break;
    case 'overridden':
      where.push(`s.human_status IS NOT NULL`);
      break;
    case 'confirmed':
      where.push(`EXISTS (SELECT 1 FROM qa_reviews r WHERE r.session_id = s.id AND r.decision = 'confirmed')`);
      break;
    case 'rejected':
      where.push(`EXISTS (SELECT 1 FROM qa_reviews r WHERE r.session_id = s.id AND r.decision = 'rejected')`);
      break;
    case 'critical':
      where.push(`s.critical_count > 0`);
      break;
    case 'ai_not_mistake':
      where.push(`EXISTS (SELECT 1 FROM ai_finding_reviews v WHERE v.session_id = s.id AND v.verdict = 'not_mistake')`);
      break;
    case 'ai_mistake':
      where.push(`EXISTS (SELECT 1 FROM ai_finding_reviews v WHERE v.session_id = s.id AND v.verdict = 'mistake')`);
      break;
  }
  if (q.cursor) {
    const [endedAt, id] = q.cursor.split('|');
    if (!endedAt || !id) throw new HttpError(422, 'VALIDATION_FAILED');
    const e = arg(endedAt);
    where.push(`(s.ended_at < ${e} OR (s.ended_at = ${e} AND s.id < ${arg(id)}))`);
  }

  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.external_chat_id AS externalChatId, s.source, s.workspace, s.brand, s.channel, s.started_at AS startedAt,
            s.ended_at AS endedAt, s.language, s.message_count AS messageCount, s.qa_status AS qaStatus, s.qa_score AS qaScore,
            s.finding_count AS findingCount, s.critical_count AS criticalCount, s.human_status AS humanStatus,
            (SELECT COUNT(*) FROM qa_findings f WHERE f.session_id = s.id AND f.severity = 'major') AS majorCount,
            (SELECT COUNT(*) FROM qa_findings f WHERE f.session_id = s.id AND f.severity = 'minor') AS minorCount,
            (SELECT COUNT(*) FROM qa_findings f WHERE f.session_id = s.id AND f.severity = 'opportunity_for_improvement') AS ofiCount,
            s.reviewed_at AS reviewedAt, s.sampled_for_review AS sampled,
            (SELECT COUNT(*) FROM (SELECT r.finding_id, r.decision FROM qa_reviews r WHERE r.session_id = s.id AND r.decision IN ('confirmed', 'rejected')
               AND r.created_at = (SELECT MAX(r2.created_at) FROM qa_reviews r2 WHERE r2.finding_id = r.finding_id AND r2.decision IN ('confirmed', 'rejected')))
              WHERE decision = 'confirmed') AS confirmedCount,
            (SELECT COUNT(*) FROM (SELECT r.finding_id, r.decision FROM qa_reviews r WHERE r.session_id = s.id AND r.decision IN ('confirmed', 'rejected')
               AND r.created_at = (SELECT MAX(r2.created_at) FROM qa_reviews r2 WHERE r2.finding_id = r.finding_id AND r2.decision IN ('confirmed', 'rejected')))
              WHERE decision = 'rejected') AS rejectedCount,
            (SELECT group_concat(r.comment, ' | ') FROM qa_reviews r WHERE r.session_id = s.id AND r.decision = 'rejected' AND r.comment IS NOT NULL) AS rejectReasons,
            a.id AS agentId, a.name AS agentName, a.agent_code AS agentCode, a.kind AS agentKind, s.customer_username AS customerUsername,
            substr(json_extract(s.messages_json, '$[#-1].content'), 1, 100) AS preview
       FROM chat_sessions s INDEXED BY idx_chat_sessions_ended
       JOIN agents a ON a.id = s.agent_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY s.ended_at DESC, s.id DESC
      LIMIT ${PAGE + 1}`,
  )
    .bind(...args)
    .all<{ id: string; endedAt: string; sampled: number }>();
  const more = results.length > PAGE;
  const chats = results.slice(0, PAGE).map((r) => ({ ...r, sampled: r.sampled === 1 }));
  const last = chats[chats.length - 1];
  return c.json({ chats, nextCursor: more && last ? `${last.endedAt}|${last.id}` : null });
});

/** Values for the filter controls. Workspaces come from the ICX settings, never from scanning chats. */
chatRoutes.get('/facets', async (c) => {
  const user = mustUser(c.get('user'));
  const scope = teamScope(user);
  const cur = currencyScope(user);
  // Agents and the review count only for the user's team / currencies.
  const agentWhere: string[] = [];
  const agentArgs: unknown[] = [];
  if (!scope.all) {
    agentArgs.push(scope.teamId ?? '');
    agentWhere.push(`team_id = ?${agentArgs.length}`);
  }
  if (cur) {
    agentArgs.push(JSON.stringify(cur));
    agentWhere.push(`team_id IN (SELECT id FROM teams WHERE workspace IN (SELECT value FROM json_each(?${agentArgs.length})))`);
  }
  const needWhere = [NEEDS_REVIEW];
  const needArgs: unknown[] = [];
  if (!scope.all) {
    needArgs.push(scope.teamId ?? '');
    needWhere.push(`a.team_id = ?${needArgs.length}`);
  }
  if (cur) {
    needArgs.push(JSON.stringify(cur));
    needWhere.push(`s.workspace IN (SELECT value FROM json_each(?${needArgs.length}))`);
  }
  const [config, agents, needs] = await Promise.all([
    getReaderConfig(c.env.DB),
    c.env.DB.prepare(`SELECT id, name, agent_code AS agentCode FROM agents ${agentWhere.length ? `WHERE ${agentWhere.join(' AND ')}` : ''} ORDER BY name LIMIT 1000`)
      .bind(...agentArgs)
      .all(),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM chat_sessions s JOIN agents a ON a.id = s.agent_id WHERE ${needWhere.join(' AND ')}`)
      .bind(...needArgs)
      .first<{ n: number }>(),
  ]);
  const workspaces = config.workspaces.map((w) => w.key).filter((k) => !cur || cur.includes(k));
  return c.json({ workspaces, agents: agents.results, needsReview: needs?.n ?? 0 });
});

interface SessionRow {
  id: string;
  external_chat_id: string;
  source: string;
  workspace: string | null;
  brand: string | null;
  channel: string | null;
  icx_team_id: string | null;
  customer_ref: string | null;
  started_at: string;
  ended_at: string;
  language: string | null;
  message_count: number;
  messages_json: string | null;
  archive_key: string | null;
  qa_status: string;
  qa_score: number | null;
  finding_count: number;
  critical_count: number;
  rule_set_version: number | null;
  evaluated_at: string | null;
  sampled_for_review: number;
  human_status: string | null;
  reviewed_at: string | null;
  reviewer_name: string | null;
  agent_id: string;
  agent_name: string;
  agent_kind: string;
  customer_username: string | null;
  agent_code: string;
  team_id: string | null;
  team_name: string | null;
}

async function loadSession(db: D1Database, user: AuthUser, id: string): Promise<SessionRow> {
  const row = await db
    .prepare(
      `SELECT s.*, a.id AS agent_id, a.name AS agent_name, a.agent_code, a.kind AS agent_kind, a.team_id, t.name AS team_name, u.name AS reviewer_name
         FROM chat_sessions s JOIN agents a ON a.id = s.agent_id
         LEFT JOIN teams t ON t.id = a.team_id LEFT JOIN users u ON u.id = s.reviewed_by
        WHERE s.id = ?1`,
    )
    .bind(id)
    .first<SessionRow>();
  const scope = teamScope(user);
  const cur = currencyScope(user);
  // Out-of-scope chats look exactly like missing ones.
  if (!row || (!scope.all && row.team_id !== scope.teamId) || (cur && !cur.includes((row as unknown as { workspace: string | null }).workspace ?? ''))) {
    throw new HttpError(404, 'CHAT_NOT_FOUND');
  }
  return row;
}

interface FindingRow {
  id: string;
  message_seq: number;
  rule_code: string;
  sop_defined: number;
  category: string;
  severity: Severity;
  finding_type: string;
  confidence: number;
  matched_text: string | null;
  reason: string;
  evidence_json: string;
  recommended_reply: string | null;
  rule_set_version: number;
  created_at: string;
  ai_verdict: 'mistake' | 'not_mistake' | null;
  ai_reason: string | null;
  manual_subject: string | null;
  manual_by: string | null;
}
interface ReviewRow {
  id: string;
  finding_id: string | null;
  decision: string;
  new_severity: Severity | null;
  new_status: string | null;
  comment: string | null;
  override_reason: string | null;
  created_at: string;
  reviewer_id: string;
  reviewer_name: string;
}

/** Human state of one finding, from its review history (latest decision wins). */
export function humanState(reviews: ReviewRow[]): { decision: 'confirmed' | 'rejected' | null; severity: Severity | null } {
  let decision: 'confirmed' | 'rejected' | null = null;
  let severity: Severity | null = null;
  for (const r of reviews) {
    if (r.decision === 'confirmed' || r.decision === 'rejected') decision = r.decision;
    if (r.decision === 'severity_changed' && r.new_severity) severity = r.new_severity;
  }
  return { decision, severity };
}

chatRoutes.get('/:id', async (c) => {
  const user = mustUser(c.get('user'));
  let s = await loadSession(c.env.DB, user, c.req.param('id'));
  // All reads of the page at once (one round trip for the chat's rows, the rules in parallel).
  let rulesP = latestRuleSet(c.env.DB);
  // Checked with older rules and nobody has reviewed it yet: checked again with the current SOP now,
  // so an opened chat always shows the current result (no "Re-check" click needed).
  const current = await rulesP;
  if (
    current &&
    current.rules.length > 0 &&
    s.qa_status !== 'pending' &&
    s.rule_set_version != null &&
    s.rule_set_version !== current.version &&
    s.reviewed_at == null &&
    s.human_status == null &&
    !(await c.env.DB.prepare(`SELECT 1 FROM qa_reviews WHERE session_id = ?1 AND finding_id IS NOT NULL LIMIT 1`).bind(s.id).first())
  ) {
    try {
      await recheckChat(c.env, s.id);
      s = await loadSession(c.env.DB, user, s.id);
      rulesP = Promise.resolve(current);
    } catch {
      /* shown as it was; the background pass tries again */
    }
  }
  // Agent messages stored as system messages (an agent ICX did not name, e.g. before a transfer): read again from ICX.
  let rereading = false;
  if (s.source === 'icx' && s.reviewed_at == null && s.messages_json && s.external_chat_id) {
    try {
      // Unnamed agent notes, or no player name yet (ICX shows one in the chat header): read again from ICX.
      const msgs = JSON.parse(s.messages_json) as unknown[];
      const shown = (s as { customer_username?: string | null }).customer_username;
      // A player ID guessed from the messages (e.g. a username typed in the deposit form) is not ICX's DI User ID.
      const guessed = !!shown && customerUsernameFrom(msgs as ChatMessage[]) === shown;
      if (hasUnnamedText(msgs) || !shown || guessed) {
        rereading = await rereadNow(c.env.DB, s.external_chat_id, (s as { workspace?: string | null }).workspace ?? null);
      }
    } catch {
      /* shown as it is */
    }
  }
  const [findings, reviews, media, posts] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT f.*, v.verdict AS ai_verdict, v.reason AS ai_reason, mf.subject AS manual_subject, mu.name AS manual_by
         FROM qa_findings f LEFT JOIN ai_finding_reviews v ON v.finding_id = f.id
         LEFT JOIN manual_findings mf ON mf.finding_id = f.id LEFT JOIN users mu ON mu.id = mf.created_by
        WHERE f.session_id = ?1 ORDER BY f.message_seq, f.created_at`,
    ).bind(s.id),
    c.env.DB.prepare(
      `SELECT r.*, u.name AS reviewer_name FROM qa_reviews r JOIN users u ON u.id = r.reviewer_id WHERE r.session_id = ?1 ORDER BY r.created_at, r.id`,
    ).bind(s.id),
    c.env.DB.prepare(`SELECT url, text FROM media_texts WHERE session_id = ?1`).bind(s.id),
    // Screenshot links and where each finding was posted (Telegram / Sheet).
    c.env.DB.prepare(
      `SELECT f.id, sc.url AS screenshot, p.state, p.note, p.next_at AS nextAt, p.tg_message_id AS tg, p.sheet_row AS sheetRow,
              p.tg_state AS tgState, p.tg_by AS tgBy, p.tg_username AS tgUsername, p.tg_at AS tgAt, p.tg_reason AS tgReason
         FROM qa_findings f LEFT JOIN finding_screenshots sc ON sc.finding_id = f.id LEFT JOIN finding_posts p ON p.finding_id = f.id
        WHERE f.session_id = ?1 AND (sc.url IS NOT NULL OR p.finding_id IS NOT NULL)`,
    ).bind(s.id),
  ]);
  const postBy = new Map(
    (
      posts!.results as {
        id: string;
        screenshot: string | null;
        state: string | null;
        note: string | null;
        nextAt: number | null;
        tg: string | null;
        sheetRow: number | null;
        tgState: string | null;
        tgBy: string | null;
        tgUsername: string | null;
        tgAt: number | null;
        tgReason: string | null;
      }[]
    ).map((r) => [r.id, r]),
  );
  const allReviews = reviews!.results as unknown as ReviewRow[];
  // The written exceptions of each rule ("Not a mistake when …"), from the rules in effect.
  const notes = new Map(((await rulesP)?.rules ?? []).map((r) => [r.ruleCode, (r.definition as { notMistakeWhen?: string }).notMistakeWhen ?? null]));
  const byFinding = new Map<string, ReviewRow[]>();
  for (const r of allReviews) if (r.finding_id) (byFinding.get(r.finding_id) ?? byFinding.set(r.finding_id, []).get(r.finding_id)!).push(r);
  const view = (r: ReviewRow) => ({
    id: r.id,
    decision: r.decision,
    newSeverity: r.new_severity,
    newStatus: r.new_status,
    comment: r.comment,
    overrideReason: r.override_reason,
    reviewer: r.reviewer_name,
    at: r.created_at,
  });

  let messages: unknown[] = [];
  try {
    messages = s.messages_json ? (JSON.parse(s.messages_json) as unknown[]) : [];
  } catch {
    messages = [];
  }

  return c.json({
    chat: {
      id: s.id,
      externalChatId: s.external_chat_id,
      source: s.source,
      workspace: s.workspace,
      brand: s.brand,
      channel: s.channel,
      customerRef: s.customer_ref ? s.customer_ref.slice(0, 8) : null,
      customerUsername: s.customer_username ?? null,
      startedAt: s.started_at,
      endedAt: s.ended_at,
      language: s.language,
      messageCount: s.message_count,
      archived: !s.messages_json && !!s.archive_key,
      rereading,
      agent: { id: s.agent_id, name: s.agent_name, code: s.agent_code, team: s.team_name, kind: s.agent_kind },
      icxLink: s.source === 'icx' ? await icxChatLink(c.env.DB, s.external_chat_id, s.workspace, s.agent_code, s.icx_team_id) : null,
    },
    messages,
    /** Text read from pictures / voice messages ("Read text", "Transcribe"), by link. */
    mediaTexts: Object.fromEntries((media!.results as { url: string; text: string }[]).map((m) => [m.url, m.text])),
    ai: {
      status: s.qa_status,
      score: s.qa_score,
      findingCount: s.finding_count,
      criticalCount: s.critical_count,
      ruleSetVersion: s.rule_set_version,
      evaluatedAt: s.evaluated_at,
      sampled: s.sampled_for_review === 1,
      aiReviewedAt: (s as unknown as { ai_reviewed_at: string | null }).ai_reviewed_at ?? null,
    },
    human: { status: s.human_status, reviewedAt: s.reviewed_at, reviewedBy: s.reviewer_name },
    findings: (findings!.results as unknown as FindingRow[]).map((f) => {
      const history = byFinding.get(f.id) ?? [];
      let evidence: unknown = {};
      try {
        evidence = JSON.parse(f.evidence_json);
      } catch {
        /* keep {} */
      }
      return {
        id: f.id,
        messageSeq: f.message_seq,
        ruleCode: f.rule_code,
        sopDefined: f.sop_defined === 1,
        category: f.category,
        severity: f.severity,
        findingType: f.finding_type,
        confidence: f.confidence,
        matchedText: f.matched_text,
        reason: f.reason,
        evidence,
        recommendedReply: f.recommended_reply,
        notMistakeWhen: notes.get(f.rule_code) ?? null,
        aiReview: f.ai_verdict ? { verdict: f.ai_verdict, reason: f.ai_reason ?? '' } : null,
        ruleSetVersion: f.rule_set_version,
        createdAt: f.created_at,
        /** Added by a reviewer (not found by a rule). */
        manual: f.manual_subject ? { subject: f.manual_subject, by: f.manual_by } : null,
        human: humanState(history),
        reviews: history.map(view),
        screenshotUrl: postBy.get(f.id)?.screenshot ?? null,
        notify: postBy.get(f.id)?.state
          ? {
              state: postBy.get(f.id)!.nextAt ? 'sending' : postBy.get(f.id)!.state,
              note: postBy.get(f.id)!.note,
              telegram: !!postBy.get(f.id)!.tg,
              sheet: !!postBy.get(f.id)!.sheetRow,
              // Second check in the Telegram group (Confirm / Withdraw buttons).
              tg: postBy.get(f.id)!.tgState
                ? {
                    state: postBy.get(f.id)!.tgState,
                    by: postBy.get(f.id)!.tgBy,
                    username: postBy.get(f.id)!.tgUsername,
                    at: postBy.get(f.id)!.tgAt ? new Date(postBy.get(f.id)!.tgAt!).toISOString() : null,
                    reason: postBy.get(f.id)!.tgReason,
                  }
                : null,
            }
          : null,
      };
    }),
    chatReviews: allReviews.filter((r) => !r.finding_id).map(view),
    can: {
      review: user.permissions.includes('qa.review'),
      override: user.permissions.includes('qa.override_session'),
      recheck: user.permissions.includes('qa.reevaluate'),
      aiReview: user.permissions.includes('chats.translate'),
    },
    reviewedFindings: allReviews.some((r) => !!r.finding_id),
    /** Choices for "Add mistake" (the Sheet's Subject list). */
    mistakeSubjects: user.permissions.includes('qa.review') ? await subjectList(c.env.DB) : [],
  });
});

/** AI second opinion on this chat's findings, now (uses the daily AI allowance). */
chatRoutes.post('/:id/ai-review', requirePermission('chats.translate'), async (c) => {
  const user = mustUser(c.get('user'));
  const s = await loadSession(c.env.DB, user, c.req.param('id'));
  const r = await reviewChat(c.env, s.id, user.id);
  if (r.status === 'paused') throw new HttpError(429, 'TRANSLATION_PAUSED', r.reason);
  if (r.status === 'unavailable') throw new HttpError(503, 'AI_REVIEW_FAILED', r.detail ?? r.reason);
  return c.json(r);
});

const findingReview = z
  .object({
    decision: z.enum(['confirmed', 'rejected', 'severity_changed', 'commented']),
    newSeverity: z.enum(SEVERITIES).optional(),
    comment: z.string().trim().max(2000).optional(),
    /** The finding as the page showed it: used when the chat was checked again meanwhile (the finding got a new ID). */
    ruleCode: z.string().max(60).optional(),
    messageSeq: z.number().int().optional(),
    /** Screenshot of the mistake (prnt.sc …), with Confirm; posted to Telegram and the Sheet. */
    screenshotUrl: z.string().trim().max(500).url().optional().or(z.literal('')),
  })
  .refine((v) => v.decision !== 'severity_changed' || !!v.newSeverity, { message: 'newSeverity is required', path: ['newSeverity'] })
  .refine((v) => v.decision !== 'commented' || !!v.comment, { message: 'comment is required', path: ['comment'] })
  .refine((v) => v.decision !== 'rejected' || !!v.comment, { message: 'say why the finding is rejected', path: ['comment'] });

chatRoutes.post('/:id/findings/:findingId/reviews', requirePermission('qa.review'), async (c) => {
  const user = mustUser(c.get('user'));
  const s = await loadSession(c.env.DB, user, c.req.param('id'));
  const input = await body(c, findingReview);
  let f = await c.env.DB.prepare(`SELECT id, severity FROM qa_findings WHERE id = ?1 AND session_id = ?2`)
    .bind(c.req.param('findingId'), s.id)
    .first<{ id: string; severity: Severity }>();
  // The chat was checked or read again while the page was open: the same finding (rule and message) now has
  // a new ID, so the review goes to it.
  if (!f && input.ruleCode)
    f = await c.env.DB.prepare(
      `SELECT id, severity FROM qa_findings WHERE session_id = ?1 AND rule_code = ?2 ORDER BY (message_seq = ?3) DESC, abs(message_seq - ?3) LIMIT 1`,
    )
      .bind(s.id, input.ruleCode, input.messageSeq ?? 0)
      .first<{ id: string; severity: Severity }>();
  if (!f) throw new HttpError(404, 'FINDING_NOT_FOUND');
  const id = crypto.randomUUID();
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO qa_reviews (id, finding_id, session_id, reviewer_id, decision, new_severity, comment, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    ).bind(id, f.id, s.id, user.id, input.decision, input.decision === 'severity_changed' ? input.newSeverity! : null, input.comment || null, now),
    markReviewed(c.env.DB, s.id, user.id, now, input.decision !== 'commented'),
    auditStatement(c, `qa.finding_${input.decision}`, 'qa_finding', f.id, {
      sessionId: s.id,
      chat: s.external_chat_id,
      aiSeverity: f.severity,
      ...(input.newSeverity ? { newSeverity: input.newSeverity } : {}),
    }),
    ...(input.screenshotUrl ? [screenshotStmt(c.env.DB, f.id, input.screenshotUrl, user.id)] : []),
    // Telegram / Google Sheet follow the decision (sent, edited or withdrawn).
    ...(input.decision !== 'commented'
      ? [enqueueStmt(c.env.DB, f.id, s.id, input.decision !== 'confirmed'), setStmt(c.env.DB, 'origin', new URL(c.req.url).origin)]
      : []),
  ]);
  if (input.decision !== 'commented') background(c, processNotifications(c.env, { limit: 3 }));
  return c.json({ id }, 201);
});

const manualMistake = z.object({
  subject: z.string().trim().min(1).max(60),
  severity: z.enum(SEVERITIES),
  /** The message it is about; 0 or missing = the whole chat. */
  messageSeq: z.number().int().min(0).optional(),
  remark: z.string().trim().min(3).max(2000),
  screenshotUrl: z.string().trim().max(500).url().optional().or(z.literal('')),
});

/**
 * A mistake no SOP rule finds, added by a reviewer. It is confirmed at once by that person, so it is sent to
 * Telegram and written to the Google Sheet exactly like a confirmed rule finding, and counts in the reports.
 */
chatRoutes.post('/:id/manual-findings', requirePermission('qa.review'), async (c) => {
  const user = mustUser(c.get('user'));
  const s = await loadSession(c.env.DB, user, c.req.param('id'));
  const input = await body(c, manualMistake);
  if (s.qa_status === 'pending') throw new HttpError(409, 'CHAT_NOT_CHECKED', 'This chat has not been checked yet. Try again in a minute.');
  const seq = input.messageSeq ?? 0;
  if (seq > 0) {
    let msgs: { seq?: number }[] = [];
    try {
      msgs = s.messages_json ? (JSON.parse(s.messages_json) as { seq?: number }[]) : [];
    } catch {
      msgs = [];
    }
    if (!msgs.some((m) => m.seq === seq)) throw new HttpError(422, 'MESSAGE_NOT_FOUND');
  }
  const findingId = crypto.randomUUID();
  const reviewId = crypto.randomUUID();
  const now = nowIso();
  const db = c.env.DB;
  await db.batch([
    db
      .prepare(
        `INSERT INTO qa_findings (id, session_id, message_seq, rule_id, rule_code, sop_defined, category, severity, finding_type, confidence,
                                  matched_text, reason, evidence_json, recommended_reply, rule_set_version, created_at)
         VALUES (?1, ?2, ?3, NULL, ?4, 0, 'other', ?5, 'confirmed', 1, NULL, ?6, ?7, NULL, ?8, ?9)`,
      )
      .bind(findingId, s.id, seq, manualRuleCode(input.subject), input.severity, input.remark, JSON.stringify({ manual: true }), s.rule_set_version ?? 0, now),
    db.prepare(`INSERT INTO manual_findings (finding_id, subject, created_by, created_at) VALUES (?1, ?2, ?3, ?4)`).bind(findingId, input.subject, user.id, now),
    db
      .prepare(`INSERT INTO qa_reviews (id, finding_id, session_id, reviewer_id, decision, new_severity, comment, created_at) VALUES (?1, ?2, ?3, ?4, 'confirmed', NULL, NULL, ?5)`)
      .bind(reviewId, findingId, s.id, user.id, now),
    markReviewed(db, s.id, user.id, now, true),
    auditStatement(c, 'qa.finding_added', 'qa_finding', findingId, { sessionId: s.id, chat: s.external_chat_id, subject: input.subject, severity: input.severity, messageSeq: seq }),
    ...(input.screenshotUrl ? [screenshotStmt(db, findingId, input.screenshotUrl, user.id)] : []),
    enqueueStmt(db, findingId, s.id),
    setStmt(db, 'origin', new URL(c.req.url).origin),
  ]);
  background(c, processNotifications(c.env, { limit: 3 }));
  return c.json({ id: findingId }, 201);
});

/** Work after the answer (the page does not wait for Telegram / Google). */
function background(c: { executionCtx: { waitUntil(p: Promise<unknown>): void } }, p: Promise<unknown>) {
  const safe = p.catch(() => undefined);
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    /* no execution context (tests): it just runs */
  }
}

function screenshotStmt(db: D1Database, findingId: string, url: string, userId: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO finding_screenshots (finding_id, url, set_by, set_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(finding_id) DO UPDATE SET url = excluded.url, set_by = excluded.set_by, set_at = excluded.set_at`,
    )
    .bind(findingId, url, userId, nowIso());
}

/** Add, change or remove the screenshot link of a finding; a posted message and Sheet row are updated. */
chatRoutes.post('/:id/findings/:findingId/screenshot', requirePermission('qa.review'), async (c) => {
  const user = mustUser(c.get('user'));
  const s = await loadSession(c.env.DB, user, c.req.param('id'));
  const input = await body(c, z.object({ url: z.string().trim().max(500).url().or(z.literal('')) }));
  const f = await c.env.DB.prepare(`SELECT id FROM qa_findings WHERE id = ?1 AND session_id = ?2`).bind(c.req.param('findingId'), s.id).first<{ id: string }>();
  if (!f) throw new HttpError(404, 'FINDING_NOT_FOUND');
  const posted = await c.env.DB.prepare(`SELECT 1 AS x FROM finding_posts WHERE finding_id = ?1`).bind(f.id).first();
  await c.env.DB.batch([
    input.url ? screenshotStmt(c.env.DB, f.id, input.url, user.id) : c.env.DB.prepare(`DELETE FROM finding_screenshots WHERE finding_id = ?1`).bind(f.id),
    auditStatement(c, 'qa.finding_screenshot', 'qa_finding', f.id, { sessionId: s.id, url: input.url || null }),
    ...(posted ? [enqueueStmt(c.env.DB, f.id, s.id, true)] : []),
  ]);
  if (posted) background(c, processNotifications(c.env, { limit: 3 }));
  return c.json({ ok: true });
});

const chatReview = z
  .object({
    decision: z.enum(['reviewed', 'commented', 'overridden']),
    newStatus: z.enum(['pass', 'fail', 'review']).optional(),
    overrideReason: z.string().trim().max(2000).optional(),
    comment: z.string().trim().max(2000).optional(),
  })
  .refine((v) => v.decision !== 'overridden' || (!!v.newStatus && !!v.overrideReason), { message: 'new status and reason are required', path: ['overrideReason'] })
  .refine((v) => v.decision !== 'commented' || !!v.comment, { message: 'comment is required', path: ['comment'] });

chatRoutes.post('/:id/reviews', requirePermission('qa.review', 'qa.override_session'), async (c) => {
  const user = mustUser(c.get('user'));
  const s = await loadSession(c.env.DB, user, c.req.param('id'));
  const input = await body(c, chatReview);
  if (input.decision === 'overridden' && !user.permissions.includes('qa.override_session')) throw new HttpError(403, 'FORBIDDEN');
  if (input.decision !== 'overridden' && !user.permissions.includes('qa.review')) throw new HttpError(403, 'FORBIDDEN');
  const id = crypto.randomUUID();
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO qa_reviews (id, finding_id, session_id, reviewer_id, decision, new_status, comment, override_reason, created_at)
       VALUES (?1, NULL, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
    ).bind(id, s.id, user.id, input.decision, input.decision === 'overridden' ? input.newStatus! : null, input.comment || null, input.overrideReason || null, now),
    markReviewed(c.env.DB, s.id, user.id, now, input.decision !== 'commented'),
    auditStatement(c, `qa.chat_${input.decision}`, 'chat_session', s.id, {
      chat: s.external_chat_id,
      aiStatus: s.qa_status,
      ...(input.decision === 'overridden' ? { humanStatus: input.newStatus, previousHumanStatus: s.human_status } : {}),
    }),
  ];
  if (input.decision === 'overridden') {
    stmts.push(c.env.DB.prepare(`UPDATE chat_sessions SET human_status = ?2 WHERE id = ?1`).bind(s.id, input.newStatus!));
  }
  await c.env.DB.batch(stmts);
  return c.json({ id }, 201);
});

/**
 * Delete chats (testing phase). Only chats nobody has reviewed yet: review history can never be deleted.
 * Their QA result is taken out of the reports; the ICX reader may read them again on a later sync.
 */
chatRoutes.post('/delete', requirePermission('integrations.manage'), async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const { ids } = await body(c, z.object({ ids: z.array(z.string().min(1).max(100)).min(1).max(100) }));
  let deleted = 0;
  let reviewed = 0;
  for (const id of [...new Set(ids)]) {
    const chat = await db
      .prepare(
        `SELECT s.id, s.source, s.external_chat_id, s.agent_id, a.team_id, s.conversation_date, s.messages_json, s.qa_status, s.qa_score
           FROM chat_sessions s JOIN agents a ON a.id = s.agent_id WHERE s.id = ?1`,
      )
      .bind(id)
      .first<{ id: string; source: string; external_chat_id: string; agent_id: string; team_id: string | null; conversation_date: string; messages_json: string | null; qa_status: string; qa_score: number | null }>();
    if (!chat) continue;
    if (await db.prepare(`SELECT 1 FROM qa_reviews WHERE session_id = ?1 LIMIT 1`).bind(id).first()) {
      reviewed++;
      continue;
    }
    const stmts: D1PreparedStatement[] = [];
    const messages = chat.messages_json ? (JSON.parse(chat.messages_json) as ChatMessage[]) : [];
    if (chat.qa_status !== 'pending' && !isBotOnlyChat(messages)) {
      const { results: old } = await db
        .prepare(`SELECT severity, category, rule_code AS ruleCode, sop_defined FROM qa_findings WHERE session_id = ?1`)
        .bind(id)
        .all<{ severity: Severity; category: string; ruleCode: string; sop_defined: number }>();
      stmts.push(statsStatement(db, chat, { status: chat.qa_status, score: chat.qa_score ?? 0, findings: old.map((o) => ({ ...o, sopDefined: o.sop_defined === 1 })) }, -1));
    }
    stmts.push(
      db.prepare(`DELETE FROM ai_finding_reviews WHERE session_id = ?1`).bind(id),
      db.prepare(`DELETE FROM qa_findings WHERE session_id = ?1`).bind(id),
      db.prepare(`DELETE FROM translations WHERE session_id = ?1`).bind(id),
      db.prepare(`DELETE FROM media_texts WHERE session_id = ?1`).bind(id),
      db.prepare(`DELETE FROM chat_sessions WHERE id = ?1`).bind(id),
      // Let the ICX reader pick it up again if it is still in its reading window.
      db.prepare(`DELETE FROM icx_queue WHERE session_id = ?1`).bind(chat.source === 'icx' ? chat.external_chat_id : ''),
      auditStatement(c, 'chat.deleted', 'chat_session', id, { chat: chat.external_chat_id, by: user.email }),
    );
    await db.batch(stmts);
    deleted++;
  }
  return c.json({ deleted, skippedReviewed: reviewed });
});

/** Check this chat again with the rules currently in effect. */
chatRoutes.post('/:id/recheck', requirePermission('qa.reevaluate'), async (c) => {
  const user = mustUser(c.get('user'));
  const s = await loadSession(c.env.DB, user, c.req.param('id'));
  const r = await recheckChat(c.env, s.id);
  await auditStatement(c, 'qa.chat_rechecked', 'chat_session', s.id, { chat: s.external_chat_id, previousStatus: s.qa_status, ...r }).run();
  return c.json(r);
});

/** A decision (not a plain comment) marks the chat as reviewed by this person. */
function markReviewed(db: D1Database, sessionId: string, userId: string, at: string, decisive: boolean): D1PreparedStatement {
  return decisive
    ? db.prepare(`UPDATE chat_sessions SET reviewed_at = ?2, reviewed_by = ?3 WHERE id = ?1`).bind(sessionId, at, userId)
    : db.prepare(`SELECT 1`);
}

function nextDay(d: string): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}
