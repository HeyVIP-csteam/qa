import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { insertSessionStatement, seedTeamAndAgent } from './fixtures';
import { createUser, login, loginAs, req } from './auth-helpers';

async function loginWith(role: 'admin' | 'qa_manager', currencies: string[] | null) {
  const u = await createUser(role);
  await env.DB.prepare(`UPDATE users SET currencies = ?2 WHERE id = ?1`).bind(u.id, currencies ? JSON.stringify(currencies) : null).run();
  const { cookie } = await login(u.email, u.password);
  return { ...u, cookie };
}

beforeAll(async () => {
  await seedTeamAndAgent('cinr');
  await seedTeamAndAgent('cpkr');
  await env.DB.batch([
    env.DB.prepare(`UPDATE teams SET workspace = 'INR' WHERE id = 'team-cinr'`),
    env.DB.prepare(`UPDATE teams SET workspace = 'PKR' WHERE id = 'team-cpkr'`),
    await insertSessionStatement({ id: 'cur-inr', externalId: 'CUR-INR', agentId: 'agent-cinr' }),
    await insertSessionStatement({ id: 'cur-pkr', externalId: 'CUR-PKR', agentId: 'agent-cpkr' }),
    env.DB.prepare(`UPDATE chat_sessions SET workspace = 'INR' WHERE id = 'cur-inr'`),
    env.DB.prepare(`UPDATE chat_sessions SET workspace = 'PKR' WHERE id = 'cur-pkr'`),
  ]);
});

describe('currency access', () => {
  it('an INR-only account sees only INR chats, teams, agents and currency choices', async () => {
    const inr = await loginWith('qa_manager', ['INR']);
    const list = (await (await req(inr.cookie, '/api/chats?q=Agent%20c')).json()) as { chats: { id: string }[] };
    expect(list.chats.map((c) => c.id)).toEqual(['cur-inr']);
    expect((await req(inr.cookie, '/api/chats/cur-pkr')).status).toBe(404);
    expect((await req(inr.cookie, '/api/chats/cur-inr')).status).toBe(200);
    const facets = (await (await req(inr.cookie, '/api/chats/facets')).json()) as { workspaces: string[]; agents: { id: string }[] };
    expect(facets.workspaces).toEqual(['INR']);
    expect(facets.agents.map((a) => a.id)).not.toContain('agent-cpkr');
    const teams = (await (await req(inr.cookie, '/api/teams')).json()) as { teams: { id: string }[] };
    expect(teams.teams.map((t) => t.id)).toEqual(['team-cinr']);
    const agents = (await (await req(inr.cookie, '/api/agents')).json()) as { agents: { id: string }[] };
    expect(agents.agents.map((a) => a.id)).toEqual(['agent-cinr']);
  });

  it('the dashboard filters by currency', async () => {
    const sa = await loginAs('super_admin');
    await env.DB.batch([
      env.DB.prepare(`INSERT OR REPLACE INTO daily_stats (date, team_id, agent_id, chats, pass) VALUES ('2026-12-01', 'team-cinr', 'agent-cinr', 5, 5)`),
      env.DB.prepare(`INSERT OR REPLACE INTO daily_stats (date, team_id, agent_id, chats, pass) VALUES ('2026-12-01', 'team-cpkr', 'agent-cpkr', 7, 7)`),
    ]);
    const get = async (qs: string) => ((await (await req(sa.cookie, `/api/dashboard?from=2026-12-01&to=2026-12-01${qs}`)).json()) as { totals: { chats: number } }).totals.chats;
    const all = await get('');
    expect(await get('&workspace=INR')).toBe(all - 7);
    expect(await get('&workspace=PKR')).toBe(all - 5);
  });

  it('the owner and accounts given both currencies see everything', async () => {
    for (const cookie of [(await loginAs('super_admin')).cookie, (await loginWith('qa_manager', ['INR', 'PKR'])).cookie, (await loginWith('qa_manager', null)).cookie]) {
      const list = (await (await req(cookie, '/api/chats?q=Agent%20c')).json()) as { chats: { id: string }[] };
      expect(list.chats.map((c) => c.id).sort()).toEqual(['cur-inr', 'cur-pkr']);
    }
  });

  it('new accounts must get a currency; nobody gives more than they see', async () => {
    const sa = await loginAs('super_admin');
    const none = await req(sa.cookie, '/api/admin/users', { method: 'POST', json: { email: 'c0@example.com', name: 'C0', role: 'admin', currencies: [] } });
    expect(none.status).toBe(422);
    const bad = await req(sa.cookie, '/api/admin/users', { method: 'POST', json: { email: 'c1@example.com', name: 'C1', role: 'admin', currencies: ['USD'] } });
    expect(bad.status).toBe(422);
    const ok = await req(sa.cookie, '/api/admin/users', { method: 'POST', json: { email: 'c2@example.com', name: 'C2', role: 'admin', currencies: ['pkr'] } });
    expect(ok.status).toBe(201);
    const users = (await (await req(sa.cookie, '/api/admin/users')).json()) as { users: { email: string; currencies: string[] | null }[]; currencyChoices: string[] };
    expect(users.users.find((u) => u.email === 'c2@example.com')!.currencies).toEqual(['PKR']);
    expect(users.currencyChoices).toEqual(['INR', 'PKR']);

    const inrAdmin = await loginWith('admin', ['INR']);
    const more = await req(inrAdmin.cookie, '/api/admin/users', { method: 'POST', json: { email: 'c3@example.com', name: 'C3', role: 'admin', currencies: ['PKR'] } });
    expect(more.status).toBe(403);
    const target = await createUser('qa_reviewer');
    expect((await req(inrAdmin.cookie, `/api/admin/users/${target.id}`, { method: 'PATCH', json: { currencies: null } })).status).toBe(403);
    expect((await req(sa.cookie, `/api/admin/users/${target.id}`, { method: 'PATCH', json: { currencies: ['INR', 'PKR'] } })).status).toBe(200);
  });
});
