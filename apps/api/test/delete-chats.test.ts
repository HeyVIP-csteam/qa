import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { insertSessionStatement, sampleMessages, seedTeamAndAgent } from './fixtures';
import { loginAs, req } from './auth-helpers';

beforeAll(async () => {
  await seedTeamAndAgent('del');
  await env.DB.batch([
    await insertSessionStatement({ id: 'del-1', externalId: 'DEL-1', agentId: 'agent-del', messages: sampleMessages(4) }),
    await insertSessionStatement({ id: 'del-2', externalId: 'DEL-2', agentId: 'agent-del', messages: sampleMessages(4) }),
    await insertSessionStatement({ id: 'del-3', externalId: 'DEL-3', agentId: 'agent-del', messages: sampleMessages(4) }),
  ]);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO qa_findings (id, session_id, message_seq, rule_code, category, severity, finding_type, confidence, reason, rule_set_version) VALUES ('df-1', 'del-1', 2, 'SOP-X-001', 'other', 'minor', 'potential', 0.7, 'x', 1)`),
  ]);
});

describe('delete chats (testing phase)', () => {
  it('deletes unreviewed chats with their findings, keeps reviewed ones, and needs the admin permission', async () => {
    const leader = (await loginAs('team_leader')).cookie;
    expect((await req(leader, '/api/chats/delete', { method: 'POST', json: { ids: ['del-1'] } })).status).toBe(403);

    const owner = (await loginAs('super_admin')).cookie;
    // del-3 gets a human comment first: its history must stay.
    expect((await req(owner, '/api/chats/del-3/reviews', { method: 'POST', json: { decision: 'commented', comment: 'checked' } })).status).toBeLessThan(300);
    const r = await req(owner, '/api/chats/delete', { method: 'POST', json: { ids: ['del-1', 'del-2', 'del-3', 'nope'] } });
    expect(await r.json()).toEqual({ deleted: 2, skippedReviewed: 1 });
    const left = await env.DB.prepare(`SELECT id FROM chat_sessions WHERE id LIKE 'del-%' ORDER BY id`).all();
    expect(left.results).toEqual([{ id: 'del-3' }]);
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM qa_findings WHERE session_id = 'del-1'`).first()).toEqual({ n: 0 });
  });
});

describe('View chat link', () => {
  it('links to the chat in the ICX Genie help desk', async () => {
    await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO agents (id, agent_code, name) VALUES ('agent-link', '0fcce11e-95d1-4e80-9828-59f4a89e7b48', 'Lavanya')`),
      await insertSessionStatement({ id: 'link-1', externalId: 'cee2ece4-bfc1-4717-8c8c-154dfb98c42a', agentId: 'agent-link', messages: sampleMessages(2), source: 'icx' }),
    ]);
    await env.DB.prepare(`UPDATE chat_sessions SET workspace = 'INR' WHERE id = 'link-1'`).run();
    const owner = (await loginAs('super_admin')).cookie;
    const d = (await (await req(owner, '/api/chats/link-1')).json()) as { chat: { icxLink: string | null } };
    expect(d.chat.icxLink).toBe(
      'https://cs002.icxglobal.ai/workspaces/d27fa953-9e8e-4957-a6be-930405ab80cf/help-desk?t=live-chat&member_id=0fcce11e-95d1-4e80-9828-59f4a89e7b48&session_id=cee2ece4-bfc1-4717-8c8c-154dfb98c42a',
    );
    await env.DB.prepare(`UPDATE chat_sessions SET icx_team_id = '02ef0315-9f39-4762-9e40-6eb9fe2de1cc' WHERE id = 'link-1'`).run();
    const d2 = (await (await req(owner, '/api/chats/link-1')).json()) as { chat: { icxLink: string | null } };
    expect(d2.chat.icxLink).toBe(
      'https://cs002.icxglobal.ai/workspaces/d27fa953-9e8e-4957-a6be-930405ab80cf/help-desk?t=live-chat&member_id=0fcce11e-95d1-4e80-9828-59f4a89e7b48&team_id=02ef0315-9f39-4762-9e40-6eb9fe2de1cc&session_id=cee2ece4-bfc1-4717-8c8c-154dfb98c42a',
    );
  });
});
