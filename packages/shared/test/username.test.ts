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
