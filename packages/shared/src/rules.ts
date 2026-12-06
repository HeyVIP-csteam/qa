/**
 * SOP rules: the 8 rule types, their definitions (validated with zod) and the checker that runs one
 * rule against one chat. Pure functions, no I/O: the same code runs in the browser (rule test on
 * recent chats) and in the rule engine (milestone 8), so a test result equals the real result.
 *
 * Matching is literal and explainable: every hit says which message and which words. Phrases may be
 * in any language; text is normalised (NFKC, lower case, spacing) before matching.
 */
import { z } from 'zod';
import type { ChatMessage, FindingType, RuleType, Severity } from './enums';

const phrase = z.string().trim().min(1).max(200);
const phrases = z.array(phrase).min(1).max(50);

export const RULE_DEFINITION_SCHEMAS = {
  required_phrase: z.object({
    phrases,
    /** Which agent messages must contain one of the phrases. */
    scope: z.enum(['any', 'first', 'last']).default('any'),
  }),
  forbidden_phrase: z.object({ phrases }),
  trigger_response: z.object({
    /** Words in a customer message that start the rule. */
    triggers: phrases,
    /** One of these must appear in the agent's next replies. */
    responses: phrases,
    withinAgentMessages: z.number().int().min(1).max(10).default(3),
  }),
  sequence: z.object({
    steps: z.array(z.object({ label: z.string().trim().min(1).max(100), phrases })).min(2).max(8),
  }),
  fact_value: z.object({
    /** The agent is talking about this topic … */
    topics: phrases,
    /** … then the value must be one of these … */
    correctValues: phrases,
    /** … and must never be one of these. */
    wrongValues: z.array(phrase).max(50).default([]),
  }),
  response_time: z.object({
    measure: z.enum(['first_response', 'every_response']),
    maxSeconds: z.number().int().min(10).max(24 * 3600),
  }),
  template_similarity: z.object({
    /** Agent messages containing one of these are compared with the template. */
    triggers: phrases,
    template: z.string().trim().min(5).max(2000),
    minSimilarity: z.number().min(0.2).max(1).default(0.6),
  }),
  message_hygiene: z.object({
    checks: z.array(z.enum(['all_caps', 'empty', 'duplicate', 'too_long'])).min(1),
    maxLength: z.number().int().min(50).max(5000).default(1000),
  }),
} as const satisfies Record<RuleType, z.ZodType>;

export type RuleDefinition<T extends RuleType = RuleType> = z.infer<(typeof RULE_DEFINITION_SCHEMAS)[T]>;

export function parseRuleDefinition(type: RuleType, def: unknown): { ok: true; value: RuleDefinition } | { ok: false; error: string } {
  const r = RULE_DEFINITION_SCHEMAS[type].safeParse(def);
  if (r.success) return { ok: true, value: r.data as RuleDefinition };
  const i = r.error.issues[0]!;
  return { ok: false, error: `${i.path.join('.') || 'definition'}: ${i.message}` };
}

export const RULE_TYPE_LABELS: Record<RuleType, { label: string; help: string }> = {
  required_phrase: { label: 'Must say', help: 'An agent reply must contain one of the phrases.' },
  forbidden_phrase: { label: 'Must not say', help: 'Any agent reply containing one of the phrases is a finding.' },
  trigger_response: { label: 'Trigger → response', help: 'When the customer mentions X, the agent must answer with Y.' },
  sequence: { label: 'Steps in order', help: 'Steps must happen in the given order.' },
  fact_value: { label: 'Correct value', help: 'When the agent talks about a topic, the value (time, amount …) must match the SOP.' },
  response_time: { label: 'Response time', help: 'The agent must reply within a time limit.' },
  template_similarity: { label: 'Close to template', help: 'Certain replies must stay close to the standard wording.' },
  message_hygiene: { label: 'Message hygiene', help: 'Formatting checks: all capitals, empty, repeated or very long messages.' },
};

/** The rule as the checker needs it (also the shape stored in a rule-set snapshot). */
export interface ExecutableRule {
  id: string;
  ruleCode: string;
  title: string;
  sopDefined: boolean;
  category: string;
  severity: Severity;
  ruleType: RuleType;
  definition: RuleDefinition;
  recommendedReply: string | null;
}

export interface RuleHit {
  messageSeq: number;
  matchedText: string | null;
  reason: string;
  findingType: FindingType;
  confidence: number;
}

// ------------------------------------------------------------------ text matching

const normCache = new Map<string, string>();
export function normalizeText(s: string): string {
  const hit = normCache.get(s);
  if (hit !== undefined) return hit;
  const out = normalizeUncached(s);
  if (normCache.size > 5000) normCache.clear();
  normCache.set(s, out);
  return out;
}
function normalizeUncached(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[​-‍﻿]/g, '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const LATIN_EDGE = /[a-z0-9]/;
/** Phrase found in text? Latin phrases match whole words only ("refund" does not match "refunded"); other scripts match anywhere. */
export function findPhrase(text: string, phraseRaw: string): string | null {
  const t = normalizeText(text);
  const p = normalizeText(phraseRaw);
  if (!p) return null;
  let from = 0;
  while (true) {
    const i = t.indexOf(p, from);
    if (i < 0) return null;
    const before = t[i - 1] ?? ' ';
    const after = t[i + p.length] ?? ' ';
    const okBefore = !LATIN_EDGE.test(p[0]!) || !LATIN_EDGE.test(before);
    const okAfter = !LATIN_EDGE.test(p[p.length - 1]!) || !LATIN_EDGE.test(after);
    if (okBefore && okAfter) return phraseRaw.trim();
    from = i + 1;
  }
}
const findAny = (text: string, list: readonly string[]) => {
  for (const p of list) {
    const f = findPhrase(text, p);
    if (f) return f;
  }
  return null;
};

/** Character-trigram Dice similarity; works for any script. */
export function similarity(a: string, b: string): number {
  const grams = (s: string) => {
    const t = ` ${normalizeText(s).replace(/[^\p{L}\p{N} ]/gu, '')} `;
    const m = new Map<string, number>();
    for (let i = 0; i < t.length - 2; i++) {
      const g = t.slice(i, i + 3);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const x = grams(a);
  const y = grams(b);
  let inter = 0;
  let total = 0;
  for (const [g, n] of x) {
    inter += Math.min(n, y.get(g) ?? 0);
    total += n;
  }
  for (const n of y.values()) total += n;
  return total === 0 ? 0 : (2 * inter) / total;
}

const quote = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ------------------------------------------------------------------ the checker

export function evaluateRule(rule: Pick<ExecutableRule, 'ruleType' | 'definition'>, messages: readonly ChatMessage[]): RuleHit[] {
  const agent = messages.filter((m) => m.sender === 'agent');
  const hits: RuleHit[] = [];
  switch (rule.ruleType) {
    case 'required_phrase': {
      const d = rule.definition as RuleDefinition<'required_phrase'>;
      if (agent.length === 0) return [];
      const scope = d.scope === 'first' ? [agent[0]!] : d.scope === 'last' ? [agent[agent.length - 1]!] : agent;
      if (!scope.some((m) => findAny(m.content, d.phrases))) {
        const at = scope[scope.length - 1]!;
        const where = d.scope === 'first' ? 'the first agent reply' : d.scope === 'last' ? 'the last agent reply' : 'any agent reply';
        hits.push({ messageSeq: at.seq, matchedText: null, reason: `Required wording not found in ${where} (expected e.g. “${d.phrases[0]}”).`, findingType: 'potential', confidence: 0.7 });
      }
      break;
    }
    case 'forbidden_phrase': {
      const d = rule.definition as RuleDefinition<'forbidden_phrase'>;
      for (const m of agent) {
        const f = findAny(m.content, d.phrases);
        if (f) hits.push({ messageSeq: m.seq, matchedText: f, reason: `Agent used forbidden wording “${f}”.`, findingType: 'confirmed', confidence: 0.95 });
      }
      break;
    }
    case 'trigger_response': {
      const d = rule.definition as RuleDefinition<'trigger_response'>;
      let coveredUntil = -1;
      messages.forEach((m, i) => {
        if (m.sender !== 'customer' || i <= coveredUntil) return;
        const trig = findAny(m.content, d.triggers);
        if (!trig) return;
        const next: ChatMessage[] = [];
        let j = i + 1;
        for (; j < messages.length && next.length < d.withinAgentMessages; j++) if (messages[j]!.sender === 'agent') next.push(messages[j]!);
        coveredUntil = j - 1;
        if (next.length === 0) return; // the agent never replied: response-time rules cover that
        if (!next.some((a) => findAny(a.content, d.responses))) {
          hits.push({
            messageSeq: next[next.length - 1]!.seq,
            matchedText: trig,
            reason: `Customer mentioned “${trig}” (message #${m.seq}) but the next ${next.length} agent repl${next.length > 1 ? 'ies' : 'y'} did not include the required response (e.g. “${d.responses[0]}”).`,
            findingType: 'potential',
            confidence: 0.7,
          });
        }
      });
      break;
    }
    case 'sequence': {
      const d = rule.definition as RuleDefinition<'sequence'>;
      const firstAt = d.steps.map((s) => agent.find((m) => findAny(m.content, s.phrases)));
      for (let k = 1; k < d.steps.length; k++) {
        const later = firstAt[k];
        if (!later) continue;
        for (let j = 0; j < k; j++) {
          const earlier = firstAt[j];
          if (!earlier || earlier.seq > later.seq) {
            hits.push({
              messageSeq: later.seq,
              matchedText: findAny(later.content, d.steps[k]!.phrases),
              reason: `“${d.steps[k]!.label}” happened before “${d.steps[j]!.label}”${earlier ? ` (message #${earlier.seq})` : ' (not done at all)'}.`,
              findingType: 'potential',
              confidence: 0.75,
            });
            break;
          }
        }
      }
      break;
    }
    case 'fact_value': {
      const d = rule.definition as RuleDefinition<'fact_value'>;
      for (const m of agent) {
        const topic = findAny(m.content, d.topics);
        if (!topic) continue;
        const wrong = findAny(m.content, d.wrongValues);
        if (wrong) {
          hits.push({ messageSeq: m.seq, matchedText: wrong, reason: `Wrong value “${wrong}” for “${topic}”; the SOP says “${d.correctValues[0]}”.`, findingType: 'confirmed', confidence: 0.9 });
        } else if (/\d/.test(m.content) && !findAny(m.content, d.correctValues)) {
          hits.push({
            messageSeq: m.seq,
            matchedText: quote(m.content, 80),
            reason: `Agent gave a figure about “${topic}” that is not the SOP value (“${d.correctValues[0]}”). Check the message.`,
            findingType: 'needs_review',
            confidence: 0.5,
          });
        }
      }
      break;
    }
    case 'response_time': {
      const d = rule.definition as RuleDefinition<'response_time'>;
      let waitingSince: ChatMessage | null = null;
      for (const m of messages) {
        if (m.sender === 'customer') {
          waitingSince ??= m;
        } else if (m.sender === 'agent' && waitingSince) {
          const secs = Math.round((Date.parse(m.sentAt) - Date.parse(waitingSince.sentAt)) / 1000);
          if (secs > d.maxSeconds) {
            hits.push({
              messageSeq: m.seq,
              matchedText: null,
              reason: `${d.measure === 'first_response' ? 'First reply' : 'Reply'} took ${fmtSecs(secs)} after the customer's message #${waitingSince.seq}; the limit is ${fmtSecs(d.maxSeconds)}.`,
              findingType: 'confirmed',
              confidence: 0.95,
            });
          }
          waitingSince = null;
          if (d.measure === 'first_response') break;
        }
      }
      break;
    }
    case 'template_similarity': {
      const d = rule.definition as RuleDefinition<'template_similarity'>;
      for (const m of agent) {
        if (!findAny(m.content, d.triggers)) continue;
        const sim = similarity(m.content, d.template);
        if (sim < d.minSimilarity) {
          hits.push({
            messageSeq: m.seq,
            matchedText: quote(m.content, 80),
            reason: `Reply is ${Math.round(sim * 100)}% similar to the standard wording (minimum ${Math.round(d.minSimilarity * 100)}%).`,
            findingType: 'potential',
            confidence: 0.6,
          });
        }
      }
      break;
    }
    case 'message_hygiene': {
      const d = rule.definition as RuleDefinition<'message_hygiene'>;
      let prev: string | null = null;
      for (const m of agent) {
        const text = m.content.trim();
        const letters = text.replace(/[^A-Za-z]/g, '');
        if (d.checks.includes('empty') && text === '') hits.push(h(m, null, 'Empty message.'));
        else if (d.checks.includes('all_caps') && letters.length >= 12 && letters === letters.toUpperCase()) hits.push(h(m, quote(text, 60), 'Message written in all capitals.'));
        if (d.checks.includes('too_long') && text.length > d.maxLength) hits.push(h(m, null, `Message is ${text.length} characters (limit ${d.maxLength}).`));
        if (d.checks.includes('duplicate') && text && prev === normalizeText(text)) hits.push(h(m, quote(text, 60), 'Same message sent twice in a row.'));
        prev = text ? normalizeText(text) : prev;
      }
      break;
    }
  }
  return hits;
}

const h = (m: ChatMessage, matched: string | null, reason: string): RuleHit => ({ messageSeq: m.seq, matchedText: matched, reason, findingType: 'confirmed', confidence: 0.9 });

function fmtSecs(s: number) {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ''}`.trim();
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}
