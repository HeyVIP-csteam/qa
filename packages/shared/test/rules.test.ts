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
    // Later replies only: the first reply has its own rule.
    const r = rule('response_time', { measure: 'every_response', maxSeconds: 120 });
    expect(evaluateRule(r, chat(['customer', 'hi', 0], ['agent', 'hello', 200], ['customer', 'x', 10], ['agent', 'y', 30]))).toEqual([]);
    expect(evaluateRule(r, chat(['customer', 'hi', 0], ['agent', 'hello', 20], ['customer', 'x', 10], ['customer', 'y', 100], ['agent', 'z', 100]))).toMatchObject([{ messageSeq: 5 }]);
    // First reply after a workflow: timed from the hand-over, not from the customer's menu clicks.
    const f = rule('response_time', { measure: 'first_response', maxSeconds: 120 });
    const wf = chat(['workflow', 'Choose', 0], ['customer', '🔘 Deposit', 10], ['workflow', 'Connecting you to an agent', 300], ['agent', 'Hello sir', 100]);
    expect(evaluateRule(f, wf)).toEqual([]);
    const slow = chat(['workflow', 'Choose', 0], ['customer', '🔘 Deposit', 10], ['workflow', 'Connecting you to an agent', 30], ['agent', 'Hello sir', 150]);
    expect(evaluateRule(f, slow)).toMatchObject([{ messageSeq: 4, reason: expect.stringContaining('hand-over') }]);
    expect(evaluateRule(f, chat(['customer', 'hi', 0], ['agent', 'hello', 200]))).toMatchObject([{ messageSeq: 2 }]);
  });

  it('must-not-say after a workflow, spam and reply language', () => {
    const r = rule('forbidden_phrase', { phrases: ['how can i help', 'what is your issue'], scope: 'after_workflow' });
    expect(evaluateRule(r, chat(['workflow', 'Choose'], ['customer', '🔘 Deposit'], ['agent', 'Hello sir'], ['agent', 'How can I help you?']))).toMatchObject([{ messageSeq: 4 }]);
    expect(evaluateRule(r, chat(['customer', 'hi'], ['agent', 'Hello sir, how can I help you?']))).toEqual([]);
    const spam = rule('message_hygiene', { checks: ['duplicate'] });
    expect(evaluateRule(spam, chat(['agent', 'Please wait'], ['agent', 'Please wait']))).toEqual([]);
    expect(evaluateRule(spam, chat(['agent', 'Please wait'], ['customer', '?'], ['agent', 'please  wait'], ['agent', 'Please wait']))).toHaveLength(1);
    const lang = rule('message_hygiene', { checks: ['same_language'] });
    expect(evaluateRule(lang, chat(['customer', 'sir mera deposit nahi aaya abhi tak'], ['agent', 'Dear sir, please share your UTR number']))).toMatchObject([{ messageSeq: 2 }]);
    expect(evaluateRule(lang, chat(['customer', 'sir mera deposit nahi aaya abhi tak'], ['agent', 'Sir aap apna UTR number bhej dijiye, hum check kar rahe hain']))).toEqual([]);
    expect(evaluateRule(lang, chat(['customer', 'My deposit is not received yet'], ['agent', 'Dear sir, please share your UTR number']))).toEqual([]);
    expect(evaluateRule(lang, chat(['customer', '🔘 Deposit'], ['agent', 'Dear sir, please share your UTR number']))).toEqual([]);
  });

  it('template and hygiene', () => {
    const t = rule('template_similarity', { triggers: ['sorry'], template: 'We are sorry for the inconvenience caused.', minSimilarity: 0.6 });
    expect(evaluateRule(t, chat(['agent', 'sorry']))).toHaveLength(1);
    expect(evaluateRule(t, chat(['agent', 'We are very sorry for the inconvenience caused.']))).toHaveLength(0);
    const hy = rule('message_hygiene', { checks: ['all_caps', 'duplicate'], duplicateTimes: 2 });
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

describe('rule settings from the Excel template', () => {
  it('turns the template columns into a rule', async () => {
    const { ruleFromHint } = await import('../src/sop-text');
    expect(ruleFromHint({ check: 'Must not say (first replies after workflow)', words1: 'how can i help; what is your issue', severity: 'Minor', category: 'Poor Customer Handling' })).toMatchObject({
      ruleType: 'forbidden_phrase',
      definition: { phrases: ['how can i help', 'what is your issue'], scope: 'after_workflow' },
      severity: 'minor',
      category: 'poor_customer_handling',
    });
    expect(ruleFromHint({ check: 'Response time (first reply)', setting: '2 min' }).definition).toEqual({ measure: 'first_response', maxSeconds: 120 });
    expect(ruleFromHint({ check: 'Response time (later replies)', setting: '3 minutes' }).definition).toEqual({ measure: 'every_response', maxSeconds: 180 });
    expect(ruleFromHint({ check: 'Trigger → response', words1: 'a; b', words2: 'utr', setting: '2' }).definition).toEqual({ triggers: ['a', 'b'], responses: ['utr'], withinAgentMessages: 2, skipIfDetailsGiven: false });
    expect(ruleFromHint({ check: 'Trigger → response', words1: 'a', words2: 'utr', setting: '3; skip if details given', except: 'The player already gave the form.' }).definition).toEqual({
      triggers: ['a'], responses: ['utr'], withinAgentMessages: 3, skipIfDetailsGiven: true, notMistakeWhen: 'The player already gave the form.',
    });
    expect(ruleFromHint({ check: 'Spam', setting: '3' }).definition).toMatchObject({ checks: ['duplicate'], duplicateTimes: 3 });
    expect(ruleFromHint({ check: 'Must say (last reply)', words1: 'anything else', severity: 'Opportunity' })).toMatchObject({ ruleType: 'required_phrase', severity: 'opportunity_for_improvement', definition: { scope: 'last' } });
    expect(ruleFromHint({ check: 'something else' }).ruleType).toBeUndefined();
    expect(ruleFromHint({ check: 'Steps in order', words1: 'please wait', words2: 'thank you for waiting' }).definition).toEqual({
      steps: [{ label: 'Step 1', phrases: ['please wait'] }, { label: 'Step 2', phrases: ['thank you for waiting'] }],
      lastAloneOk: false,
    });
    expect(ruleFromHint({ check: 'Steps in order', words1: 'first warning > second warning; 2nd warning > third warning' }).definition).toEqual({
      steps: [
        { label: 'Step 1', phrases: ['first warning'] },
        { label: 'Step 2', phrases: ['second warning', '2nd warning'] },
        { label: 'Step 3', phrases: ['third warning'] },
      ],
      lastAloneOk: false,
    });
  });
});

describe('customer silent after the welcome message', () => {
  it('requires "are we still connected" before closing', async () => {
    const { parseRuleDefinition: p, evaluateRule: ev } = await import('../src/rules');
    const def = p('required_phrase', { phrases: ['are we still connected'], scope: 'if_customer_silent' });
    if (!def.ok) throw new Error(def.error);
    const r = { ruleType: 'required_phrase' as const, definition: def.value };
    const c = (...m: [ChatMessage['sender'], string][]) => m.map(([sender, content], i) => ({ seq: i + 1, sender, senderName: sender, content, sentAt: new Date(1e12 + i * 60_000).toISOString() }));
    // closed directly: violation
    expect(ev(r, c(['workflow', 'Choose'], ['customer', '🔘 Deposit'], ['agent', 'Hello sir, welcome']))).toMatchObject([{ messageSeq: 3, findingType: 'confirmed' }]);
    // asked, still no reply, closed: fine
    expect(ev(r, c(['workflow', 'Choose'], ['customer', '🔘 Deposit'], ['agent', 'Hello sir, welcome'], ['agent', 'Sir, are we still connected?']))).toEqual([]);
    // the customer replied: not checked
    expect(ev(r, c(['workflow', 'Choose'], ['agent', 'Hello sir, welcome'], ['customer', 'deposit issue'], ['agent', 'Please share UTR']))).toEqual([]);
    // the agent answered the problem (given in the workflow form) and asked "anything else?": solved, not checked
    expect(
      ev(r, c(['workflow', 'Form'], ['customer', '📋 Form submitted\nUsername: x'], ['agent', 'Dear Player, welcome'], ['agent', 'Aapko 24 ghante wait karna hoga'], ['agent', 'Can I help you with anything else ?'])),
    ).toEqual([]);
    // no workflow before the agent: not checked
    expect(ev(r, c(['customer', 'hi'], ['agent', 'Hello sir, welcome']))).toEqual([]);
    // the closing rule ("anything else" in the last reply) is skipped in the silent case only
    const close = p('required_phrase', { phrases: ['anything else'], scope: 'last' });
    if (!close.ok) throw new Error(close.error);
    const cr = { ruleType: 'required_phrase' as const, definition: close.value };
    expect(ev(cr, c(['workflow', 'Choose'], ['customer', '🔘 Deposit'], ['agent', 'Hello sir, welcome'], ['agent', 'Sir, are we still connected?']))).toEqual([]);
    expect(ev(cr, c(['workflow', 'Choose'], ['agent', 'Hello sir'], ['customer', 'deposit issue'], ['agent', 'Done, bye']))).toHaveLength(1);
    const { ruleFromHint } = await import('../src/sop-text');
    expect(ruleFromHint({ check: 'Must say (if customer does not reply)', words1: 'are we still connected' }).definition).toEqual({ phrases: ['are we still connected'], scope: 'if_customer_silent', autoCounts: false });
  });
});

describe('reply language names the real language', () => {
  it('says Telugu / Hindi / Urdu, and accepts a reply in the same language', async () => {
    const { parseRuleDefinition: p, evaluateRule: ev, languageOf } = await import('../src/rules');
    const def = p('message_hygiene', { checks: ['same_language'] });
    if (!def.ok) throw new Error(def.error);
    const r = { ruleType: 'message_hygiene' as const, definition: def.value };
    const c = (...m: [ChatMessage['sender'], string][]) => m.map(([sender, content], i) => ({ seq: i + 1, sender, senderName: sender, content, sentAt: new Date(1e12 + i * 1000).toISOString() }));
    const te = 'Madya lo ela amount add cheyakapothe chala chirakestadi';
    expect(ev(r, c(['customer', te], ['agent', 'Sir, please give us a moment. I will check this for you and update you shortly.']))).toMatchObject([
      { reason: 'Customer wrote in Telugu, the agent replied in English.' },
    ]);
    // a Telugu reply with a few stray Telugu-script characters is still Telugu
    expect(ev(r, c(['customer', te], ['agent', 'Sir, deposit mottaniki sambandhinchi mee aానను memu artham chesukuntunnamu.']))).toEqual([]);
    expect(languageOf('sir mera deposit nahi aaya abhi tak')).toBe('hi-ur');
    expect(languageOf('janab mera paisay abhi tak nahi aaye')).toBe('ur');
    expect(languageOf('मेरा पैसा अभी तक नहीं आया है')).toBe('hi');
    expect(ev(r, c(['customer', 'sir mera deposit nahi aaya abhi tak'], ['agent', 'Dear sir, please share your UTR number']))).toMatchObject([
      { reason: 'Customer wrote in Hindi / Urdu, the agent replied in English.' },
    ]);
    // The workspace decides: INR → Hindi, PKR → Urdu.
    const hu = c(['customer', 'sir mera deposit nahi aaya abhi tak'], ['agent', 'Dear sir, please share your UTR number']);
    expect(ev(r, hu, { workspace: 'INR' })).toMatchObject([{ reason: 'Customer wrote in Hindi, the agent replied in English.' }]);
    expect(ev(r, hu, { workspace: 'PKR' })).toMatchObject([{ reason: 'Customer wrote in Urdu, the agent replied in English.' }]);
  });
});

describe('must-not-say reads the meaning', () => {
  it('a forbidden word in a negative sentence is not a promise', async () => {
    const { parseRuleDefinition: p, evaluateRule: ev } = await import('../src/rules');
    const def = p('forbidden_phrase', { phrases: ['guaranteed', 'immediately'] });
    if (!def.ok) throw new Error(def.error);
    const r = { ruleType: 'forbidden_phrase' as const, definition: def.value };
    const c = (t: string) => [{ seq: 1, sender: 'agent' as const, senderName: 'a', content: t, sentAt: new Date().toISOString() }];
    expect(ev(r, c('I understand your urgency, Sir; however, it is not possible to expedite the process immediately.'))).toEqual([]);
    expect(ev(r, c("Sir, it won't be possible to receive it immediately. You will need to wait."))).toEqual([]);
    expect(ev(r, c('Do not worry, it will be credited immediately.'))).toHaveLength(1);
    expect(ev(r, c('Your withdrawal is guaranteed today.'))).toHaveLength(1);
    expect(ev(r, c('It is not delayed but it will arrive immediately'))).toHaveLength(1);
    // Words that must never appear at all: negation does not matter.
    const strict = p('forbidden_phrase', { phrases: ['baji'], ignoreNegated: false });
    if (!strict.ok) throw new Error(strict.error);
    expect(ev({ ruleType: 'forbidden_phrase', definition: strict.value }, c('We are not BAJI, sir.'))).toHaveLength(1);
  });
});
