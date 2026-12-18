/**
 * Runs the QA engine over chats waiting for a check, and stores the results:
 *  - one qa_findings row per finding (engine output, read-only),
 *  - the AI result on chat_sessions (status, score, counts, rule-set version, sampling),
 *  - the chat's contribution to daily_stats (what the Dashboard reads).
 *
 * Each run handles a small batch so it fits the free plan's 10 ms CPU limit; the trigger Worker
 * calls it every minute. A lock stops two runs from checking the same chat at the same time.
 */
import { evaluateChat, isBotOnlyChat, sampledForReview, type ChatMessage, type EngineFinding, type ExecutableRule } from '@icx/shared';
import type { Env } from '../env';
import { HttpError } from '../lib/http';
import { getQaThresholds } from '../routes/settings';
import { UsageGuard } from '../usage/guard';

export const ENGINE_BATCH = 6;
const LOCK_KEY = 'qa_run_lock';
const LOCK_MS = 50_000;

export interface RuleSetSnapshot {
  version: number;
  rules: ExecutableRule[];
}

export async function latestRuleSet(db: D1Database): Promise<RuleSetSnapshot | null> {
  const r = await db.prepare(`SELECT version, rules_snapshot_json FROM rule_sets ORDER BY version DESC LIMIT 1`).first<{ version: number; rules_snapshot_json: string }>();
  return r ? { version: r.version, rules: JSON.parse(r.rules_snapshot_json) as ExecutableRule[] } : null;
}

interface ChatRow {
  id: string;
  agent_id: string;
  team_id: string | null;
  conversation_date: string;
  messages_json: string;
  workspace: string | null;
  channel?: string | null;
  brand?: string | null;
  /** 'bot' agents are kept out of QA scores (daily_stats). */
  kind?: string;
}

/** Statements that store one evaluated chat and add its contribution to daily_stats. */
function resultStatements(db: D1Database, chat: ChatRow, rs: RuleSetSnapshot, result: ReturnType<typeof evaluateChat>, sampleRate: number, now: string): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = [];
  for (const f of result.findings) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO qa_findings (id, session_id, message_seq, rule_id, rule_code, sop_defined, category, severity, finding_type, confidence,
             matched_text, reason, evidence_json, recommended_reply, rule_set_version)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`,
        )
        .bind(
          crypto.randomUUID(),
          chat.id,
          f.messageSeq,
          f.ruleId,
          f.ruleCode,
          f.sopDefined ? 1 : 0,
          f.category,
          f.severity,
          f.findingType,
          f.confidence,
          f.matchedText,
          f.reason,
          JSON.stringify({ ruleTitle: f.ruleTitle }),
          f.recommendedReply,
          rs.version,
        ),
    );
  }
  const critical = result.findings.filter((f) => f.severity === 'critical').length;
  const sampled = result.status === 'pass' && !result.botOnly && sampledForReview(chat.id, sampleRate) ? 1 : 0;
  stmts.push(
    db
      .prepare(
        `UPDATE chat_sessions SET qa_status = ?2, qa_score = ?3, finding_count = ?4, critical_count = ?5, rule_set_version = ?6, evaluated_at = ?7,
           sampled_for_review = ?8, team_id = COALESCE(team_id, ?9), ai_reviewed_at = NULL WHERE id = ?1`,
      )
      .bind(chat.id, result.status, result.score, result.findings.length, critical, rs.version, now, sampled, chat.team_id),
  );
  // Bot-only chats and chats of agents marked as Bot stay out of daily_stats (no person to score).
  if (!result.botOnly && chat.kind !== 'bot') stmts.push(statsStatement(db, chat, { status: result.status, score: result.score, findings: result.findings }, +1));
  return stmts;
}

/**
 * Adds (sign +1) or removes (sign -1, for a re-check) one chat's contribution to daily_stats.
 * Category and rule counters are JSON objects updated inside SQL, so no read is needed first.
 */
export function statsStatement(
  db: D1Database,
  chat: Pick<ChatRow, 'agent_id' | 'team_id' | 'conversation_date'>,
  r: { status: string; score: number; findings: Pick<EngineFinding, 'severity' | 'category' | 'ruleCode' | 'sopDefined'>[] },
  sign: 1 | -1,
): D1PreparedStatement {
  const sev = (s: string) => r.findings.filter((f) => f.severity === s).length * sign;
  const cats = new Map<string, number>();
  const ruleHits = new Map<string, number>();
  for (const f of r.findings) {
    cats.set(f.category, (cats.get(f.category) ?? 0) + sign);
    ruleHits.set(f.ruleCode, (ruleHits.get(f.ruleCode) ?? 0) + sign);
  }
  const args: unknown[] = [
    chat.conversation_date,
    chat.agent_id,
    chat.team_id,
    sign,
    r.status === 'pass' ? sign : 0,
    r.status === 'fail' ? sign : 0,
    r.status === 'review' ? sign : 0,
    r.findings.length * sign,
    sev('critical'),
    sev('major'),
    sev('minor'),
    sev('opportunity_for_improvement'),
    sign,
    r.findings.some((f) => f.sopDefined) ? sign : 0,
    r.score * sign,
    JSON.stringify(Object.fromEntries(cats)),
    JSON.stringify(Object.fromEntries(ruleHits)),
  ];
  const merge = (col: string, entries: Map<string, number>) => {
    let expr = col;
    for (const [k, n] of entries) {
      args.push(`$."${k.replace(/"/g, '')}"`, n);
      const p = `?${args.length - 1}`;
      expr = `json_set(${expr}, ${p}, COALESCE(json_extract(${col}, ${p}), 0) + ?${args.length})`;
    }
    return expr;
  };
  // D1 allows 100 bound values per statement: 17 fixed + 2 per counter key.
  while (17 + 2 * (cats.size + ruleHits.size) > 99) ruleHits.delete([...ruleHits.keys()].pop()!);
  const catExpr = merge('daily_stats.by_category_json', cats);
  const ruleExpr = merge('daily_stats.rule_hits_json', ruleHits);
  return db
    .prepare(
      `INSERT INTO daily_stats (date, agent_id, team_id, chats, pass, fail, review, findings, critical, major, minor, ofi, sop_checks, sop_violations, score_sum, by_category_json, rule_hits_json)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
       ON CONFLICT(date, agent_id) DO UPDATE SET
         team_id = COALESCE(excluded.team_id, daily_stats.team_id),
         chats = daily_stats.chats + excluded.chats, pass = daily_stats.pass + excluded.pass, fail = daily_stats.fail + excluded.fail,
         review = daily_stats.review + excluded.review, findings = daily_stats.findings + excluded.findings,
         critical = daily_stats.critical + excluded.critical, major = daily_stats.major + excluded.major,
         minor = daily_stats.minor + excluded.minor, ofi = daily_stats.ofi + excluded.ofi,
         sop_checks = daily_stats.sop_checks + excluded.sop_checks, sop_violations = daily_stats.sop_violations + excluded.sop_violations,
         score_sum = daily_stats.score_sum + excluded.score_sum,
         by_category_json = ${catExpr}, rule_hits_json = ${ruleExpr}`,
    )
    .bind(...args);
}

export interface EngineRunResult {
  ran: boolean;
  reason?: 'no_rules' | 'locked' | 'usage_paused' | 'nothing_to_do';
  ruleSetVersion?: number;
  checked: number;
  pass: number;
  fail: number;
  review: number;
  findings: number;
  remaining?: number;
}

/** Check the next batch of chats waiting for QA. */
export async function runEngine(env: Env, opts: { now?: number; limit?: number } = {}): Promise<EngineRunResult> {
  const db = env.DB;
  const now = opts.now ?? Date.now();
  const out: EngineRunResult = { ran: false, checked: 0, pass: 0, fail: 0, review: 0, findings: 0 };
  const rs = await latestRuleSet(db);
  if (!rs || rs.rules.length === 0) return { ...out, reason: 'no_rules' };
  if (!(await new UsageGuard(db).canUse('d1_rows_written', 200))) return { ...out, reason: 'usage_paused' };

  const lock = await db
    .prepare(
      `INSERT INTO icx_state (key, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at WHERE CAST(icx_state.value AS INTEGER) < ?4`,
    )
    .bind(LOCK_KEY, String(now + LOCK_MS), new Date(now).toISOString(), now)
    .run();
  if (!lock.meta.changes) return { ...out, reason: 'locked' };

  try {
    const [thresholds, chats, brands] = await Promise.all([
      getQaThresholds(db),
      db
        .prepare(
          `SELECT s.id, s.agent_id, COALESCE(s.team_id, a.team_id) AS team_id, a.kind, s.conversation_date, s.messages_json, s.workspace, s.channel, s.brand
             FROM chat_sessions s JOIN agents a ON a.id = s.agent_id
            WHERE s.qa_status = 'pending' AND s.messages_json IS NOT NULL
            ORDER BY s.conversation_date, s.ended_at LIMIT ?1`,
        )
        .bind(opts.limit ?? ENGINE_BATCH)
        .all<ChatRow>(),
      knownBrands(db),
    ]);
    if (chats.results.length === 0) return { ...out, ran: true, reason: 'nothing_to_do', ruleSetVersion: rs.version, remaining: 0 };
    const iso = new Date(now).toISOString();
    const stmts: D1PreparedStatement[] = [];
    for (const chat of chats.results) {
      let messages: ChatMessage[];
      try {
        messages = JSON.parse(chat.messages_json) as ChatMessage[];
      } catch {
        continue;
      }
      const result = evaluateChat(rs.rules, messages, thresholds, { workspace: chat.workspace, channel: chat.channel ?? null, brand: chat.brand ?? null, knownBrands: brands });
      stmts.push(...resultStatements(db, chat, rs, result, thresholds.passSampleRate, iso));
      out.checked++;
      out[result.status]++;
      out.findings += result.findings.length;
    }
    await db.batch(stmts);
    const left = await db.prepare(`SELECT COUNT(*) AS n FROM chat_sessions WHERE qa_status = 'pending'`).first<{ n: number }>();
    return { ...out, ran: true, ruleSetVersion: rs.version, remaining: left?.n ?? 0 };
  } finally {
    await db.prepare(`UPDATE icx_state SET value = '0' WHERE key = ?1`).bind(LOCK_KEY).run();
  }
}

/**
 * Check one chat again with the current rules (after rules changed). Not allowed once a person has
 * reviewed any of its findings: their review must stay attached to the findings it was about.
 */
// Brands seen in ICX chats (the brands the agents handle): read once every 6 hours per Worker instance.
let brandCache: { at: number; list: string[] } | null = null;
export async function knownBrands(db: D1Database): Promise<string[]> {
  if (brandCache && Date.now() - brandCache.at < 6 * 3_600_000) return brandCache.list;
  const { results } = await db
    .prepare(`SELECT DISTINCT brand FROM chat_sessions WHERE brand IS NOT NULL AND brand <> '' AND conversation_date >= date('now', '-60 days')`)
    .all<{ brand: string }>();
  brandCache = { at: Date.now(), list: results.map((r) => r.brand) };
  return brandCache.list;
}

export async function recheckChat(env: Env, chatId: string): Promise<{ status: string; score: number; findings: number; ruleSetVersion: number }> {
  const db = env.DB;
  const rs = await latestRuleSet(db);
  if (!rs || rs.rules.length === 0) throw new HttpError(409, 'NO_RULES_IN_EFFECT');
  const chat = await db
    .prepare(
      `SELECT s.id, s.agent_id, COALESCE(s.team_id, a.team_id) AS team_id, a.kind, s.conversation_date, s.messages_json, s.workspace, s.channel, s.brand, s.qa_status, s.qa_score
         FROM chat_sessions s JOIN agents a ON a.id = s.agent_id WHERE s.id = ?1`,
    )
    .bind(chatId)
    .first<ChatRow & { qa_status: string; qa_score: number | null }>();
  if (!chat || !chat.messages_json) throw new HttpError(404, 'CHAT_NOT_FOUND');
  const reviewed = await db.prepare(`SELECT 1 FROM qa_reviews WHERE session_id = ?1 AND finding_id IS NOT NULL LIMIT 1`).bind(chatId).first();
  if (reviewed) throw new HttpError(409, 'CHAT_FINDINGS_REVIEWED');

  const stmts: D1PreparedStatement[] = [];
  if (chat.qa_status !== 'pending') {
    const countedInStats = chat.kind !== 'bot' && !isBotOnlyChat(JSON.parse(chat.messages_json) as ChatMessage[]);
    const { results: old } = await db
      .prepare(`SELECT severity, category, rule_code AS ruleCode, sop_defined FROM qa_findings WHERE session_id = ?1`)
      .bind(chatId)
      .all<{ severity: EngineFinding['severity']; category: string; ruleCode: string; sop_defined: number }>();
    if (countedInStats) {
      stmts.push(statsStatement(db, chat, { status: chat.qa_status, score: chat.qa_score ?? 0, findings: old.map((o) => ({ ...o, sopDefined: o.sop_defined === 1 })) }, -1));
    }
    stmts.push(db.prepare(`DELETE FROM ai_finding_reviews WHERE session_id = ?1`).bind(chatId));
    stmts.push(db.prepare(`DELETE FROM qa_findings WHERE session_id = ?1`).bind(chatId));
  }
  const [thresholds, brands] = await Promise.all([getQaThresholds(db), knownBrands(db)]);
  const result = evaluateChat(rs.rules, JSON.parse(chat.messages_json) as ChatMessage[], thresholds, { workspace: chat.workspace, channel: chat.channel ?? null, brand: chat.brand ?? null, knownBrands: brands });
  stmts.push(...resultStatements(db, chat, rs, result, thresholds.passSampleRate, new Date().toISOString()));
  await db.batch(stmts);
  return { status: result.status, score: result.score, findings: result.findings.length, ruleSetVersion: rs.version };
}
