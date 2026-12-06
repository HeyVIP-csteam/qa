import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../src/enums';
import { evaluateRule, findPhrase, parseRuleDefinition, similarity } from '../src/rules';
import { detectSignals, excerptInText, toClauses, type SopText } from '../src/sop-text';

let t0 = Date.parse('2026-12-06T02:00:00Z');
const chat = (...msgs: [ChatMessage['sender'], string, number?][]): ChatMessage[] =>
  msgs.map(([sender, content, gap = 30], i) => ({ seq: i + 1, sender, senderName: sender, content, sentAt: new Date((t0 += gap * 1000)).toISOString() }));
const rule = <T extends Parameters<typeof parseRuleDefinition>[0]>(ruleType: T, def: unknown) => {
  const p = parseRuleDefinition(ruleType, def);
  if (!p.ok) throw new Error(p.error);
  return { ruleType, definition: p.value };
};

describe('phrase matching', () => {
  it('matches whole words for Latin, substrings for other scripts, ignoring case and spacing', () => {
    expect(findPhrase('Please share your UTR  number', 'utr number')).toBe('utr number');
    expect(findPhrase('It was refunded', 'refund')).toBeNull();
    expect(findPhrase('您的退款将在7个工作日内到账', '7个工作日')).toBe('7个工作日');
    expect(findPhrase('aapka deposit aa gaya', 'Deposit')).toBe('Deposit');
  });
  it('measures similarity in any script', () => {
    expect(similarity('Sorry for the inconvenience caused', 'We are sorry for the inconvenience caused')).toBeGreaterThan(0.7);
    expect(similarity('ok', 'We are sorry for the inconvenience caused')).toBeLessThan(0.2);
  });
});

describe('rule checker', () => {
  it('must say / must not say', () => {
    const c = chat(['customer', 'hi'], ['agent', 'Hello sir'], ['agent', 'Done. Have a nice day']);
    expect(evaluateRule(rule('required_phrase', { phrases: ['anything else'], scope: 'last' }), c)).toMatchObject([{ messageSeq: 3, findingType: 'potential' }]);
    expect(evaluateRule(rule('required_phrase', { phrases: ['nice day'], scope: 'last' }), c)).toEqual([]);
    expect(evaluateRule(rule('forbidden_phrase', { phrases: ['hello sir', 'guaranteed'] }), c)).toMatchObject([{ messageSeq: 2, matchedText: 'hello sir', findingType: 'confirmed' }]);
  });

  it('trigger → response', () => {
    const r = rule('trigger_response', { triggers: ['deposit not received', 'deposit nahi'], responses: ['UTR'], withinAgentMessages: 2 });
    expect(evaluateRule(r, chat(['customer', 'Mera deposit nahi aaya'], ['agent', 'Please wait'], ['agent', 'Checking']))).toMatchObject([{ messageSeq: 3, matchedText: 'deposit nahi' }]);
    expect(evaluateRule(r, chat(['customer', 'Mera deposit nahi aaya'], ['agent', 'Please share the UTR']))).toEqual([]);
  });

  it('steps in order', () => {
    const r = rule('sequence', { steps: [{ label: 'Verify identity', phrases: ['user id', 'registered number'] }, { label: 'Give balance', phrases: ['balance'] }] });
    expect(evaluateRule(r, chat(['agent', 'Your balance is 500'], ['agent', 'What is your user ID?']))).toMatchObject([{ messageSeq: 1 }]);
    expect(evaluateRule(r, chat(['agent', 'Your user ID please?'], ['agent', 'Your balance is 500']))).toEqual([]);
  });

  it('correct value', () => {
    const r = rule('fact_value', { topics: ['refund', '退款'], correctValues: ['7 working days', '7个工作日'], wrongValues: ['3 days'] });
    expect(evaluateRule(r, chat(['agent', 'Your refund will arrive in 3 days']))).toMatchObject([{ findingType: 'confirmed', matchedText: '3 days' }]);
    expect(evaluateRule(r, chat(['agent', 'Your refund will arrive in 5 days']))).toMatchObject([{ findingType: 'needs_review' }]);
    expect(evaluateRule(r, chat(['agent', '退款将在7个工作日内到账']))).toEqual([]);
  });

  it('response time', () => {
    const r = rule('response_time', { measure: 'every_response', maxSeconds: 120 });
    expect(evaluateRule(r, chat(['customer', 'hi', 0], ['agent', 'hello', 200], ['customer', 'x', 10], ['agent', 'y', 30]))).toMatchObject([{ messageSeq: 2 }]);
  });

  it('template and hygiene', () => {
    const t = rule('template_similarity', { triggers: ['sorry'], template: 'We are sorry for the inconvenience caused.', minSimilarity: 0.6 });
    expect(evaluateRule(t, chat(['agent', 'sorry']))).toHaveLength(1);
    expect(evaluateRule(t, chat(['agent', 'We are very sorry for the inconvenience caused.']))).toHaveLength(0);
    const hy = rule('message_hygiene', { checks: ['all_caps', 'duplicate'] });
    expect(evaluateRule(hy, chat(['agent', 'PLEASE WAIT FOR SOME TIME'], ['agent', 'ok noted'], ['agent', 'OK  noted']))).toHaveLength(2);
  });

  it('rejects invalid definitions with a readable reason', () => {
    expect(parseRuleDefinition('forbidden_phrase', { phrases: [] })).toMatchObject({ ok: false });
    expect(parseRuleDefinition('response_time', { measure: 'first_response', maxSeconds: 1 })).toMatchObject({ ok: false, error: expect.stringContaining('maxSeconds') });
  });
});

describe('SOP text', () => {
  const doc: SopText = {
    format: 'docx',
    pageCount: null,
    blocks: [
      { id: 'b1', page: null, section: null, kind: 'heading', text: 'Refund handling' },
      { id: 'b2', page: null, section: 'Refund handling', kind: 'paragraph', text: 'Agents must tell the customer that refunds take 7 working days. Thank the customer. 退款不得承诺3天内到账。' },
    ],
  };
  it('splits sentences and marks candidates', () => {
    const c = toClauses(doc);
    expect(c.map((x) => x.text)).toEqual(['Refund handling', 'Agents must tell the customer that refunds take 7 working days.', 'Thank the customer.', '退款不得承诺3天内到账。']);
    expect(c[0]!.signals).toEqual([]);
    expect(c[1]!.signals).toEqual(expect.arrayContaining(['must', 'time limit']));
    expect(c[2]!.signals).toEqual([]);
    expect(c[3]!.signals).toContain('禁止');
    expect(detectSignals('Deposit above ₹5,000 needs approval')).toContain('amount');
  });
  it('accepts only excerpts that are really in the document', () => {
    expect(excerptInText('agents MUST tell the customer that refunds  take 7 working days', doc)).toBe(true);
    expect(excerptInText('Agents must offer a bonus', doc)).toBe(false);
  });
});
