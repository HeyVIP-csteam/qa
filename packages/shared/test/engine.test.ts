import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../src/enums';
import { evaluateChat, sampledForReview } from '../src/engine';
import { DEFAULT_QA_THRESHOLDS as T } from '../src/qa';
import { parseRuleDefinition, type ExecutableRule } from '../src/rules';

const rule = (code: string, severity: ExecutableRule['severity'], ruleType: ExecutableRule['ruleType'], def: unknown): ExecutableRule => {
  const p = parseRuleDefinition(ruleType, def);
  if (!p.ok) throw new Error(p.error);
  return { id: code, ruleCode: code, title: code, sopDefined: true, category: 'sop_violation', severity, ruleType, definition: p.value, recommendedReply: null };
};
const chat = (...texts: [ChatMessage['sender'], string][]): ChatMessage[] =>
  texts.map(([sender, content], i) => ({ seq: i + 1, sender, senderName: sender, content, sentAt: new Date(Date.UTC(2026, 11, 6, 2, 0, i * 20)).toISOString() }));

const BONUS = rule('SOP-B-001', 'critical', 'forbidden_phrase', { phrases: ['free bonus'] });
const RUDE = rule('SOP-C-001', 'major', 'forbidden_phrase', { phrases: ['not my problem'] });
const CLOSE = rule('SOP-C-002', 'minor', 'required_phrase', { phrases: ['anything else'], scope: 'last' });
const UTR = rule('SOP-D-001', 'major', 'trigger_response', { triggers: ['deposit'], responses: ['utr'] });

describe('evaluateChat', () => {
  it('passes a clean chat with score 100', () => {
    const r = evaluateChat([BONUS, CLOSE], chat(['customer', 'hi'], ['agent', 'Anything else I can help with?']), T);
    expect(r).toMatchObject({ status: 'pass', score: 100, findings: [] });
  });
  it('fails on a confirmed critical and deducts points', () => {
    const r = evaluateChat([BONUS, CLOSE], chat(['customer', 'hi'], ['agent', 'You get a FREE bonus today']), T);
    expect(r.status).toBe('fail');
    expect(r.findings.map((f) => f.ruleCode)).toEqual(['SOP-B-001', 'SOP-C-002']);
    expect(r.score).toBe(100 - 40); // the missing closing is "potential": no deduction
  });
  it('fails on two confirmed majors, not on one', () => {
    expect(evaluateChat([RUDE], chat(['agent', 'not my problem'], ['agent', 'Not my problem.']), T)).toMatchObject({ status: 'fail', score: 70 });
    expect(evaluateChat([RUDE], chat(['agent', 'not my problem']), T)).toMatchObject({ status: 'pass', score: 85 });
  });
  it('sends uncertain major findings to review', () => {
    const r = evaluateChat([UTR], chat(['customer', 'my deposit is missing'], ['agent', 'please wait']), T);
    expect(r).toMatchObject({ status: 'review', score: 100 });
  });
  it('a broken rule does not stop the others', () => {
    const broken = { ...BONUS, ruleCode: 'X', definition: null as never };
    expect(evaluateChat([broken, BONUS], chat(['agent', 'free bonus']), T).findings).toHaveLength(1);
  });
  it('samples about the configured share of chats, deterministically', () => {
    const ids = Array.from({ length: 4000 }, (_, i) => `chat-${i}`);
    const n = ids.filter((id) => sampledForReview(id, 0.05)).length;
    expect(n / ids.length).toBeGreaterThan(0.035);
    expect(n / ids.length).toBeLessThan(0.065);
    expect(sampledForReview('chat-7', 0.05)).toBe(sampledForReview('chat-7', 0.05));
    expect(sampledForReview('chat-7', 0)).toBe(false);
  });

  it('does not score chats where no agent replied (workflow / bot only)', () => {
    const r = evaluateChat([BONUS, CLOSE], chat(['customer', 'deposit'], ['workflow', 'Please choose'], ['bot', 'FREE bonus']), T);
    expect(r).toMatchObject({ status: 'pass', score: 100, botOnly: true, findings: [] });
  });
});
