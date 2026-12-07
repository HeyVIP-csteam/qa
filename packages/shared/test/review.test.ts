import { describe, expect, it } from 'vitest';
import { buildReviewPrompt, estimateReviewNeurons, parseReviewOutput, transcriptFor } from '../src';

const m = (seq: number, sender: string, content: string) => ({ seq, sender, senderName: sender === 'agent' ? 'Zoya' : sender, content, sentAt: `2026-12-07T07:5${seq % 10}:00Z` }) as never;

describe('AI review prompt', () => {
  it('gives the whole chat, the SOP rule and its exceptions; pictures carry their read text', () => {
    const p = buildReviewPrompt({
      messages: [m(1, 'customer', 'Withdrawal Pending'), m(2, 'agent', 'Kya ap abi bi connected hen?'), m(3, 'customer', '[image] https://x.test/a.png')],
      findings: [{ id: 'f1', messageSeq: 2, ruleCode: 'SOP-F1-018', severity: 'major', reason: 'no withdrawal id' }],
      rules: [{ ruleCode: 'SOP-F1-018', title: 'Ask for the withdrawal ID first', sopText: 'Ask for the ID', notMistakeWhen: 'The player stopped replying' }],
      mediaTexts: { 'https://x.test/a.png': 'UTR 222268308000' },
    });
    expect(p.user).toContain('Not a mistake when: The player stopped replying');
    expect(p.user).toContain('SOP says: Ask for the ID');
    expect(p.user).toContain('#2 Agent (Zoya) 15:52: Kya ap abi bi connected hen?');
    expect(p.user).toContain('[picture; its content: UTR 222268308000]');
    expect(p.system).toContain('Roman Urdu');
    expect(estimateReviewNeurons(p.system.length + p.user.length)).toBeGreaterThan(100);
  });

  it('keeps messages near findings when a chat is very long', () => {
    const msgs = Array.from({ length: 200 }, (_, i) => m(i + 1, i % 2 ? 'agent' : 'customer', 'x'.repeat(300)));
    const t = transcriptFor(msgs, [100]);
    expect(t).toContain('#100 ');
    expect(t).toContain('left out');
    expect(t.length).toBeLessThan(24_000);
  });

  it('reads the answer, also when wrapped in text', () => {
    const f = [{ id: 'a' }, { id: 'b' }];
    expect(parseReviewOutput('Sure! {"reviews":[{"n":1,"verdict":"not_mistake","reason":"#10 asks if connected."},{"n":2,"verdict":"mistake","reason":"No ID asked."}]}', f)).toEqual([
      { findingId: 'a', verdict: 'not_mistake', reason: '#10 asks if connected.' },
      { findingId: 'b', verdict: 'mistake', reason: 'No ID asked.' },
    ]);
    expect(parseReviewOutput('{"n":2,"verdict":"Not Mistake","reason":"ok"} broken', f)).toEqual([{ findingId: 'b', verdict: 'not_mistake', reason: 'ok' }]);
    expect(parseReviewOutput('no idea', f)).toEqual([]);
  });
});
