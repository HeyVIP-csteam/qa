import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@icx/shared';
import { insertSessionStatement, seedTeamAndAgent } from './fixtures';
import { loginAs, req } from './auth-helpers';
import { autoReview } from '../src/qa/ai-review';

const prompts: string[] = [];
const AI = {
  async run(_model: string, input: { messages: { role: string; content: string }[] }) {
    prompts.push(input.messages[1]!.content);
    return {
      response: '{"reviews":[{"n":1,"verdict":"not_mistake","reason":"#2 asks if the player is still connected; no reply, closing is correct."}]}',
      usage: { prompt_tokens: 900, completion_tokens: 60 },
    };
  },
};
const withAi = { ...env, AI };
const m = (seq: number, sender: ChatMessage['sender'], content: string): ChatMessage => ({ seq, sender, senderName: sender, content, sentAt: new Date(Date.UTC(2026, 11, 7, 7, seq)).toISOString() });

beforeAll(async () => {
  await seedTeamAndAgent('air');
  await env.DB.batch([
    await insertSessionStatement({ id: 'air-1', externalId: 'AIR-1', agentId: 'agent-air', messages: [m(1, 'customer', 'Withdrawal Pending'), m(2, 'agent', 'Kya ap abi bi connected hen?'), m(3, 'agent', 'Shukriya')] }),
    env.DB.prepare(`UPDATE chat_sessions SET qa_status = 'review', finding_count = 1 WHERE id = 'air-1'`),
    env.DB.prepare(
      `INSERT INTO qa_findings (id, session_id, message_seq, rule_code, category, severity, finding_type, confidence, reason, rule_set_version)
       VALUES ('air-f1', 'air-1', 3, 'SOP-F1-018', 'incorrect_process', 'major', 'potential', 0.7, 'no withdrawal id asked', 1)`,
    ),
  ]);
});

describe('AI review', () => {
  it('reviews a chat on request, stores the verdict per finding, never changes the QA result', async () => {
    const { cookie } = await loginAs('qa_manager');
    const r = await req(cookie, '/api/chats/air-1/ai-review', { method: 'POST', json: {}, env: withAi });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ status: 'reviewed', verdicts: 1, notMistake: 1 });
    expect(prompts[0]).toContain('Kya ap abi bi connected hen?');
    const d = (await (await req(cookie, '/api/chats/air-1')).json()) as { ai: { status: string; aiReviewedAt: string }; findings: { aiReview: { verdict: string; reason: string } }[] };
    expect(d.ai.status).toBe('review');
    expect(d.ai.aiReviewedAt).toBeTruthy();
    expect(d.findings[0]!.aiReview).toMatchObject({ verdict: 'not_mistake' });
    const list = (await (await req(cookie, '/api/chats?status=ai_not_mistake')).json()) as { chats: { id: string }[] };
    expect(list.chats.map((c) => c.id)).toContain('air-1');
    const used = await env.DB.prepare(`SELECT used FROM usage_counters WHERE metric = 'ai_neurons'`).first<{ used: number }>();
    expect(used!.used).toBeGreaterThan(0);
  });

  it('the automatic review picks chats with findings and keeps part of the allowance free', async () => {
    // Off by default; switched on here to test it.
    await env.DB.prepare(`INSERT OR REPLACE INTO app_settings (key, value_json) VALUES ('ai_review', '{"auto":true,"autoDailyNeurons":2000}')`).run();
    await env.DB.prepare(`UPDATE chat_sessions SET ai_reviewed_at = NULL WHERE id = 'air-1'`).run();
    prompts.length = 0;
    // Nearly all of today's allowance used: the automatic review waits (translation keeps working).
    await env.DB.prepare(`UPDATE usage_counters SET used = 7000 WHERE metric = 'ai_neurons'`).run();
    expect((await autoReview(withAi as never)).status).toBe('paused');
    expect(prompts).toHaveLength(0);
    await env.DB.prepare(`UPDATE usage_counters SET used = 0 WHERE metric = 'ai_neurons'`).run();
    const r = await autoReview(withAi as never);
    expect(r).toMatchObject({ status: 'reviewed' });
    expect((await autoReview(withAi as never)).status).not.toBe('reviewed'); // already reviewed
  });

  it('records usage per feature and stops the automatic review at its daily amount', async () => {
    const { cookie } = await loginAs('super_admin');
    const st = (await (await req(cookie, '/api/usage/status')).json()) as { aiByFeature: { feature: string; used: number; calls: number }[] };
    expect(st.aiByFeature.map((f) => f.feature)).toEqual(expect.arrayContaining(['ai_review', 'ai_review_auto']));
    expect((await req(cookie, '/api/settings/ai-review', { method: 'PUT', json: { auto: true, autoDailyNeurons: 1 } })).status).toBe(200);
    await env.DB.prepare(`UPDATE chat_sessions SET ai_reviewed_at = NULL WHERE id = 'air-1'`).run();
    expect(await autoReview(withAi as never)).toMatchObject({ status: 'paused', reason: 'AUTO_REVIEW_DAILY_AMOUNT_USED' });
    expect((await req(cookie, '/api/settings/ai-review', { method: 'PUT', json: { auto: false, autoDailyNeurons: 2000 } })).status).toBe(200);
    expect(await autoReview(withAi as never)).toMatchObject({ status: 'paused', reason: 'AUTO_REVIEW_OFF' });
    expect((await req(cookie, '/api/settings/ai-review', { method: 'PUT', json: { auto: true, autoDailyNeurons: 999999 } })).status).toBe(422);
  });
});

describe('follow-up work after an update', () => {
  it('re-checks chats in small batches, in the background', async () => {
    const { runFollowUps } = await import('../src/db/auto-update');
    await env.DB.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('recheck_rule_codes', 'SOP-F1-018')`).run();
    await runFollowUps(env.DB);
    const left = await env.DB.prepare(`SELECT value FROM icx_state WHERE key IN ('recheck_rule_codes', 'followups_lock')`).all();
    expect(left.results).toHaveLength(0); // fewer than one batch: finished, lock released
  });
});

describe('automatic AI review default', () => {
  it('is off unless someone switches it on', async () => {
    const { getAiReviewSettings } = await import('../src/routes/settings');
    await env.DB.prepare(`DELETE FROM app_settings WHERE key = 'ai_review'`).run();
    expect((await getAiReviewSettings(env.DB)).auto).toBe(false);
  });
});
