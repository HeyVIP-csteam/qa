/**
 * AI review: a second opinion on each finding of a chat, for the human reviewer.
 *  - Automatic: every trigger run reviews the newest chat marked Review / Fail that has no AI review
 *    yet, up to the daily amount set on the Free-tier Usage page (default 2,000 Neurons), and never
 *    when less than AUTO_KEEP_FREE of the day's AI allowance is left (translation keeps working).
 *  - On request: the "AI review" button in a chat.
 * The verdict is stored on each finding (ai_verdict, ai_reason). It never changes the QA result:
 * a person confirms or rejects.
 */
import { buildReviewPrompt, parseReviewOutput, type ChatMessage, type ReviewFinding, type ReviewRule } from '@icx/shared';
import type { Env } from '../env';
import { HttpError } from '../lib/http';
import { UsageGuard } from '../usage/guard';
import { guardedReview } from '../usage/review';
import { latestRuleSet } from './run';
import { getAiReviewSettings } from '../routes/settings';

/** Share of the daily AI allowance kept free from the automatic review. */
export const AUTO_KEEP_FREE_SHARE = 0.4;

interface Loaded {
  id: string;
  messages: ChatMessage[];
  findings: ReviewFinding[];
  rules: ReviewRule[];
  mediaTexts: Record<string, string>;
}

async function load(db: D1Database, chatId: string): Promise<Loaded | null> {
  const s = await db.prepare(`SELECT id, messages_json FROM chat_sessions WHERE id = ?1`).bind(chatId).first<{ id: string; messages_json: string | null }>();
  if (!s?.messages_json) return null;
  const [findings, media, sop] = await db.batch([
    // Mistakes added by hand are a person's decision: not given to the AI.
    db.prepare(`SELECT id, message_seq, rule_id, rule_code, severity, reason FROM qa_findings f WHERE session_id = ?1 AND NOT EXISTS (SELECT 1 FROM manual_findings mf WHERE mf.finding_id = f.id) ORDER BY message_seq, created_at LIMIT 12`).bind(chatId),
    db.prepare(`SELECT url, text FROM media_texts WHERE session_id = ?1`).bind(chatId),
    db.prepare(
      `SELECT r.rule_code, r.sop_excerpt FROM sop_rules r WHERE r.id IN (SELECT rule_id FROM qa_findings WHERE session_id = ?1 AND rule_id IS NOT NULL)`,
    ).bind(chatId),
  ]);
  const rs = await latestRuleSet(db);
  const excerpt = new Map((sop!.results as { rule_code: string; sop_excerpt: string | null }[]).map((r) => [r.rule_code, r.sop_excerpt]));
  const codes = new Set((findings!.results as { rule_code: string }[]).map((f) => f.rule_code));
  const rules: ReviewRule[] = (rs?.rules ?? [])
    .filter((r) => codes.has(r.ruleCode))
    .map((r) => ({
      ruleCode: r.ruleCode,
      title: r.title,
      sopText: excerpt.get(r.ruleCode) ?? null,
      recommendedReply: r.recommendedReply,
      notMistakeWhen: (r.definition as { notMistakeWhen?: string }).notMistakeWhen ?? null,
    }));
  let messages: ChatMessage[];
  try {
    messages = JSON.parse(s.messages_json) as ChatMessage[];
  } catch {
    return null;
  }
  return {
    id: s.id,
    messages,
    rules,
    findings: (findings!.results as { id: string; message_seq: number; rule_code: string; severity: string; reason: string }[]).map((f) => ({
      id: f.id,
      messageSeq: f.message_seq,
      ruleCode: f.rule_code,
      severity: f.severity,
      reason: f.reason,
    })),
    mediaTexts: Object.fromEntries((media!.results as { url: string; text: string }[]).map((m) => [m.url, m.text])),
  };
}

export type ReviewResult =
  | { status: 'reviewed'; verdicts: number; notMistake: number; neurons: number }
  | { status: 'nothing_to_review' }
  | { status: 'paused'; reason: string; resetsAt?: string }
  | { status: 'unavailable'; reason: string; detail?: string };

/** Review one chat now. userId: the person who asked (null = automatic). */
export async function reviewChat(env: Env, chatId: string, userId: string | null, keepFree = 0): Promise<ReviewResult> {
  const db = env.DB;
  const chat = await load(db, chatId);
  if (!chat) throw new HttpError(404, 'CHAT_NOT_FOUND');
  const now = new Date().toISOString();
  if (chat.findings.length === 0) {
    await db.prepare(`UPDATE chat_sessions SET ai_reviewed_at = ?2 WHERE id = ?1`).bind(chatId, now).run();
    return { status: 'nothing_to_review' };
  }
  const prompt = buildReviewPrompt(chat);
  const out = await guardedReview(env.AI, new UsageGuard(db), prompt, userId ? { userId } : null, keepFree);
  if (out.status === 'paused') return { status: 'paused', reason: out.reason, resetsAt: out.resetsAt };
  if (out.status === 'unavailable') return { status: 'unavailable', reason: out.reason, detail: out.detail };
  const verdicts = parseReviewOutput(out.text, chat.findings);
  await db.batch([
    ...verdicts.map((v) =>
      db
        .prepare(`INSERT OR REPLACE INTO ai_finding_reviews (finding_id, session_id, verdict, reason, created_at) VALUES (?1, ?2, ?3, ?4, ?5)`)
        .bind(v.findingId, chatId, v.verdict, v.reason, now),
    ),
    db.prepare(`UPDATE chat_sessions SET ai_reviewed_at = ?2, ai_review_neurons = COALESCE(ai_review_neurons, 0) + ?3 WHERE id = ?1`).bind(chatId, now, out.neurons),
  ]);
  return { status: 'reviewed', verdicts: verdicts.length, notMistake: verdicts.filter((v) => v.verdict === 'not_mistake').length, neurons: out.neurons };
}

/** Automatic review of the next chat (one per trigger run). */
export async function autoReview(env: Env): Promise<ReviewResult & { chatId?: string }> {
  if (!env.AI) return { status: 'unavailable', reason: 'AI_BINDING_MISSING' };
  const db = env.DB;
  const settings = await getAiReviewSettings(db);
  if (!settings.auto) return { status: 'paused', reason: 'AUTO_REVIEW_OFF' };
  const guard = new UsageGuard(db);
  const usedAuto = (await guard.featureUsage()).find((f) => f.feature === 'ai_review_auto')?.used ?? 0;
  if (usedAuto >= settings.autoDailyNeurons) return { status: 'paused', reason: 'AUTO_REVIEW_DAILY_AMOUNT_USED' };
  const next = await db
    .prepare(
      `SELECT s.id FROM chat_sessions s
        WHERE s.ai_reviewed_at IS NULL AND s.finding_count > 0 AND s.reviewed_at IS NULL AND s.messages_json IS NOT NULL
          AND s.qa_status IN ('review', 'fail')
          AND NOT EXISTS (SELECT 1 FROM qa_reviews r WHERE r.session_id = s.id AND r.finding_id IS NOT NULL)
        ORDER BY CASE s.qa_status WHEN 'review' THEN 0 ELSE 1 END, s.ended_at DESC
        LIMIT 1`,
    )
    .first<{ id: string }>();
  if (!next) return { status: 'nothing_to_review' };
  const limits = await guard.limits();
  const keepFree = Math.ceil((limits.ai_neurons.pause ?? 9000) * AUTO_KEEP_FREE_SHARE);
  const r = await reviewChat(env, next.id, null, keepFree);
  // A model error is not retried every minute: the chat can still be reviewed with the button.
  if (r.status === 'unavailable') await db.prepare(`UPDATE chat_sessions SET ai_reviewed_at = ?2 WHERE id = ?1`).bind(next.id, new Date().toISOString()).run();
  return { ...r, chatId: next.id };
}
