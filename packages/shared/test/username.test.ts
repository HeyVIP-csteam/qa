import { describe, expect, it } from 'vitest';
import { businessDay, customerUsernameFrom, looksLikeBot } from '../src';

describe('player username', () => {
  it('reads it from a form answer or a customer message', () => {
    const c = (content: string) => ({ sender: 'customer', content });
    expect(customerUsernameFrom([c('Form submitted\nPlease input your Betvisa Username: La4too\nSir please provide the screenshot')])).toBe('La4too');
    expect(customerUsernameFrom([c('hi'), c('my username : raj_123')])).toBe('raj_123');
    expect(customerUsernameFrom([{ sender: 'agent', content: 'Username: agent1' }, c('deposit not received')])).toBeNull();
    expect(customerUsernameFrom([c('Username afaq112233')])).toBe('afaq112233');
    expect(customerUsernameFrom([c('Username afaq112233 3k withdraw')])).toBe('afaq112233');
    expect(customerUsernameFrom([c('username is raj99')])).toBe('raj99');
    expect(customerUsernameFrom([c('I forgot my username please help')])).toBeNull();
  });
});

describe('business day and bots', () => {
  it('counts the day in GMT+8', () => {
    expect(businessDay('2026-12-16T16:01:00Z')).toBe('2026-12-17'); // 00:01 on 17 Dec in Taipei
    expect(businessDay('2026-12-16T15:59:00Z')).toBe('2026-12-16');
  });
  it('spots bot accounts', () => {
    expect(looksLikeBot('WORKFLOW_BOT', 'Workflow bot (no agent)')).toBe(true);
    expect(looksLikeBot('x', 'Autobots4')).toBe(true);
    expect(looksLikeBot('x', 'INR Genie Report')).toBe(true);
    expect(looksLikeBot('x', 'Abbott')).toBe(false);
    expect(looksLikeBot('x', 'Lavanya')).toBe(false);
  });
});

describe('details the customer already gave', () => {
  it('reads a one-word answer to a username question, and skips "ask for the ID" when details are given', async () => {
    const { customerGaveDetails, evaluateChat } = await import('../src');
    const msgs = [
      { seq: 1, sender: 'workflow', senderName: 'w', content: 'Please input your username', sentAt: '2026-12-07T08:40:00Z' },
      { seq: 2, sender: 'customer', senderName: 'c', content: 'malikmubashir11', sentAt: '2026-12-07T08:41:00Z' },
      { seq: 3, sender: 'customer', senderName: 'c', content: 'Withdrawal Pending', sentAt: '2026-12-07T08:42:00Z' },
      { seq: 4, sender: 'agent', senderName: 'a', content: 'Dear Sir, checking, please wait', sentAt: '2026-12-07T08:43:00Z' },
    ] as never[];
    expect(customerUsernameFrom(msgs)).toBe('malikmubashir11');
    expect(customerGaveDetails(msgs)).toBe(true);
    const rule = (skip: boolean) => ({
      id: 'r', ruleCode: 'SOP-F1-018', title: 'Ask for the withdrawal ID first', sopDefined: true, category: 'incorrect_process', severity: 'major',
      ruleType: 'trigger_response', definition: { triggers: ['withdrawal pending'], responses: ['withdrawal id'], withinAgentMessages: 3, skipIfDetailsGiven: skip }, recommendedReply: null,
    });
    const t = { pass: 85, review: 60, passSampleRate: 0, repeatMistakeThreshold: 3 } as never;
    expect(evaluateChat([rule(false)] as never, msgs, t).findings).toHaveLength(1);
    expect(evaluateChat([rule(true)] as never, msgs, t).findings).toHaveLength(0);
  });
});
