/**
 * The QA engine for one chat: run every rule of the rule set, then decide the result with the QA
 * thresholds (Settings > QA thresholds). Pure and deterministic: the same chat, rule set and
 * thresholds always give the same result.
 *
 *  FAIL   a confirmed Critical finding (if enabled), or at least N confirmed Major findings
 *  REVIEW otherwise, if any finding is uncertain (confidence below the threshold) or a Critical /
 *         Major finding is not confirmed: a person should look
 *  PASS   otherwise
 *  Score  100 minus the deduction of every confirmed finding (never below 0)
 */
import type { ChatMessage, FindingType, Severity } from './enums';
import type { QaThresholds } from './qa';
import { evaluateRule, type ChatContext, type ExecutableRule } from './rules';

export interface EngineFinding {
  ruleId: string;
  ruleCode: string;
  ruleTitle: string;
  sopDefined: boolean;
  category: string;
  severity: Severity;
  findingType: FindingType;
  confidence: number;
  messageSeq: number;
  matchedText: string | null;
  reason: string;
  recommendedReply: string | null;
}

export interface EngineResult {
  status: 'pass' | 'fail' | 'review';
  score: number;
  findings: EngineFinding[];
  /** Why the status was chosen, for the QA panel. */
  explanation: string;
  /** No agent message at all (workflow / bot only): not scored and left out of agent statistics. */
  botOnly?: boolean;
}

/** True when no agent wrote in the chat (only customer, bot, workflow or system messages). */
export function isBotOnlyChat(messages: readonly ChatMessage[]): boolean {
  return !messages.some((m) => m.sender === 'agent');
}

export function evaluateChat(rules: readonly ExecutableRule[], messages: readonly ChatMessage[], t: QaThresholds, ctx: ChatContext = {}): EngineResult {
  // Agent rules make no sense without an agent: the chat is shown, but not scored.
  if (isBotOnlyChat(messages))
    return { status: 'pass', score: 100, findings: [], botOnly: true, explanation: 'Workflow / bot only: no agent replied, so no agent rules were checked. Not counted in agent statistics.' };
  const findings: EngineFinding[] = [];
  const cur = (ctx.workspace ?? '').toUpperCase();
  for (const rule of rules) {
    // A rule for some currencies only is not checked in a chat of another currency.
    if (rule.currencies?.length && !rule.currencies.some((c) => c.toUpperCase() === cur)) continue;
    let hits;
    try {
      hits = evaluateRule(rule, messages, ctx);
    } catch {
      continue; // a broken rule must never stop the other rules
    }
    for (const h of hits) {
      findings.push({
        ruleId: rule.id,
        ruleCode: rule.ruleCode,
        ruleTitle: rule.title,
        sopDefined: rule.sopDefined,
        category: rule.category,
        severity: rule.severity,
        findingType: h.findingType,
        confidence: h.confidence,
        messageSeq: h.messageSeq,
        matchedText: h.matchedText,
        reason: h.reason,
        recommendedReply: rule.recommendedReply,
      });
    }
  }
  findings.sort((a, b) => a.messageSeq - b.messageSeq || a.ruleCode.localeCompare(b.ruleCode));

  const confirmed = findings.filter((f) => f.findingType === 'confirmed');
  const confirmedCritical = confirmed.filter((f) => f.severity === 'critical').length;
  const confirmedMajor = confirmed.filter((f) => f.severity === 'major').length;
  const score = Math.max(0, 100 - confirmed.reduce((n, f) => n + (t.deductions[f.severity] ?? 0), 0));

  if (t.failOnConfirmedCritical && confirmedCritical > 0) return { status: 'fail', score, findings, explanation: `${confirmedCritical} confirmed Critical finding(s).` };
  if (confirmedMajor >= t.failMajorCount) return { status: 'fail', score, findings, explanation: `${confirmedMajor} confirmed Major findings (limit ${t.failMajorCount}).` };
  const uncertain = findings.filter((f) => f.confidence < t.reviewConfidenceBelow || ((f.severity === 'critical' || f.severity === 'major') && f.findingType !== 'confirmed'));
  if (uncertain.length > 0) return { status: 'review', score, findings, explanation: `${uncertain.length} finding(s) need a person to confirm.` };
  return { status: 'pass', score, findings, explanation: findings.length ? 'Only minor findings.' : 'No findings.' };
}

/** Deterministic sampling of PASS chats for human review (same chat → same answer). */
export function sampledForReview(chatId: string, rate: number): boolean {
  if (rate <= 0) return false;
  let h = 2166136261;
  for (let i = 0; i < chatId.length; i++) h = Math.imul(h ^ chatId.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296 < rate;
}
