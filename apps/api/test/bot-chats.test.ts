import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { insertSessionStatement, seedTeamAndAgent } from './fixtures';
import { loginAs, req } from './auth-helpers';

describe('delete all bot-only chats', () => {
  it('deletes only unreviewed bot-only chats, in the background', async () => {
    await seedTeamAndAgent('bc');
    await env.DB.prepare(`INSERT INTO agents (id, agent_code, name, kind, status) VALUES ('bot-bc', 'WORKFLOW_BOT_BC', 'Workflow bot (no agent)', 'bot', 'active')`).run();
    const msgs = [{ seq: 1, sender: 'customer', senderName: 'C', content: 'hi', sentAt: '2026-12-10T01:00:00.000Z' }];
    await env.DB.batch([
      await insertSessionStatement({ id: 'bc-bot-1', externalId: 'BC-1', agentId: 'bot-bc', source: 'icx', messages: msgs as never }),
      await insertSessionStatement({ id: 'bc-bot-2', externalId: 'BC-2', agentId: 'bot-bc', source: 'icx', messages: msgs as never }),
      await insertSessionStatement({ id: 'bc-agent', externalId: 'BC-3', agentId: 'agent-bc', source: 'icx', messages: msgs as never }),
    ]);
    const { cookie } = await loginAs('super_admin');
    const before = (await (await req(cookie, '/api/icx/bot-chats')).json()) as { count: number };
    expect(before.count).toBeGreaterThanOrEqual(2);
    expect((await req(cookie, '/api/icx/bot-chats/delete', { method: 'POST' })).status).toBe(200);
    const { deleteBotChatsIfPending } = await import('../src/qa/delete-bot-chats');
    await deleteBotChatsIfPending(env.DB);
    const left = await env.DB.prepare(`SELECT id FROM chat_sessions WHERE id LIKE 'bc-%'`).all<{ id: string }>();
    expect(left.results.map((r) => r.id)).toEqual(['bc-agent']);
    const after = (await (await req(cookie, '/api/icx/bot-chats')).json()) as { count: number; deleting: boolean };
    expect(after).toMatchObject({ count: 0, deleting: false });
  });
});
