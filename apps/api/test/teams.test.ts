import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { STATE_KEYS, sealJson } from '../src/icx/secrets';
import { parseTeam, syncTeams } from '../src/icx/teams';
import { insertSessionStatement, sampleMessages } from './fixtures';
import { loginAs, req } from './auth-helpers';

const PEPPER = 'test-pepper-0123456789';
const INR = 'd27fa953-9e8e-4957-a6be-930405ab80cf';

const member = (id: string, name: string) => ({ id: `m-${id}`, member: { id, name, email: `${id}@x` } });
const TEAMS = {
  success: true,
  total: 3,
  data: [
    { id: 'icx-cx', name: 'CX', brand: { id: 'b1', name: 'India' }, members: [member('ag-a', 'Darsh'), member('ag-b', 'Lavanya'), member('not-in-qa', 'Mon C')] },
    { id: 'icx-in', name: 'India', brand: { id: 'b1', name: 'India' }, members: [member('ag-b', 'Lavanya'), member('ag-c', 'Vrithika ')] },
    { id: 'icx-pyt', name: 'PYT', brand: null, members: [] },
  ],
};

function fakeIcx() {
  const paths: string[] = [];
  const fetch = async (input: string, init?: RequestInit) => {
    const u = new URL(input);
    paths.push(u.pathname + u.search);
    if (u.pathname.endsWith('/auth/sign-in')) return Response.json({ data: { accessToken: 'tok' } });
    if (new Headers(init?.headers).get('authorization') !== 'Bearer tok') return new Response('no', { status: 401 });
    if (u.pathname.endsWith('/teams') && u.searchParams.get('workspace_id') === INR) return Response.json(TEAMS);
    return new Response('not found', { status: 404 });
  };
  return { fetch, paths };
}

beforeAll(async () => {
  await env.DB.batch([
    env.DB.prepare(`INSERT OR REPLACE INTO app_settings (key, value_json) VALUES ('icx_reader', ?1)`).bind(
      JSON.stringify({ enabled: false, workspaces: [{ key: 'INR', id: INR, enabled: true }], statuses: ['CLOSED'], backfillHours: 48, overlapHours: 12, sessionsPerRun: 4 }),
    ),
    env.DB.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES (?1, ?2)`).bind(STATE_KEYS.credentials, await sealJson(PEPPER, { email: 'qa@example.com', password: 'secret' })),
    env.DB.prepare(`INSERT INTO teams (id, name) VALUES ('t-hand', 'PYT')`),
    env.DB.prepare(`INSERT INTO agents (id, agent_code, name) VALUES ('A', 'ag-a', 'Darsh old'), ('B', 'ag-b', 'Lavanya'), ('C', 'ag-c', 'Vrithika ')`),
  ]);
  // Lavanya (in CX and India) handled most chats in India.
  await env.DB.batch([
    await insertSessionStatement({ id: 'tb-1', externalId: 'TB-1', agentId: 'B', messages: sampleMessages(2) }),
    await insertSessionStatement({ id: 'tb-2', externalId: 'TB-2', agentId: 'B', messages: sampleMessages(2) }),
    await insertSessionStatement({ id: 'tb-3', externalId: 'TB-3', agentId: 'B', messages: sampleMessages(2) }),
  ]);
  await env.DB.prepare(`UPDATE chat_sessions SET icx_team_id = CASE id WHEN 'tb-1' THEN 'icx-cx' ELSE 'icx-in' END WHERE id LIKE 'tb-%'`).run();
});

describe('Sync teams from ICX', () => {
  it('parses a team with its members', () => {
    expect(parseTeam(TEAMS.data[0])).toEqual({
      id: 'icx-cx',
      name: 'CX',
      brand: 'India',
      members: [
        { id: 'ag-a', name: 'Darsh', email: 'ag-a@x' },
        { id: 'ag-b', name: 'Lavanya', email: 'ag-b@x' },
        { id: 'not-in-qa', name: 'Mon C', email: 'not-in-qa@x' },
      ],
    });
  });

  it('stores the teams and puts known agents into them, by ID', async () => {
    const icx = fakeIcx();
    const { result, statements } = await syncTeams({ ...env, PASSWORD_PEPPER: PEPPER }, { fetch: icx.fetch });
    await env.DB.batch(statements);
    expect(icx.paths.some((p) => p.startsWith('/api/v1/teams?limit=100&offset=0&workspace_id=' + INR))).toBe(true);
    expect(result).toMatchObject({ teamsCreated: 2, teamsUpdated: 1, agentsAdded: 1, agentsAssigned: 3, agentsRenamed: 2, agentsInSeveralTeams: 1 });

    const teams = await env.DB.prepare(`SELECT id, name, icx_team_id AS icx, brand FROM teams WHERE icx_team_id IS NOT NULL ORDER BY name`).all();
    expect(teams.results.map((t) => [t.name, t.icx, t.brand])).toEqual([
      ['CX', 'icx-cx', 'India'],
      ['India', 'icx-in', 'India'],
      ['PYT', 'icx-pyt', null],
    ]);
    // The team added by hand ("PYT") was linked, not duplicated.
    expect((teams.results.find((t) => t.name === 'PYT') as { id: string }).id).toBe('t-hand');

    expect(await env.DB.prepare(`SELECT email FROM agents WHERE id = 'A'`).first()).toEqual({ email: 'ag-a@x' });
    const agents = await env.DB.prepare(`SELECT a.agent_code AS code, a.name, t.name AS team FROM agents a LEFT JOIN teams t ON t.id = a.team_id WHERE a.id IN ('A','B','C') ORDER BY a.agent_code`).all();
    expect(agents.results).toEqual([
      { code: 'ag-a', name: 'Darsh', team: 'CX' },
      { code: 'ag-b', name: 'Lavanya', team: 'India' }, // most chats in India
      { code: 'ag-c', name: 'Vrithika', team: 'India' },
    ]);
    // Past results move with the agent: Team performance counts Lavanya's stats under India.
    await env.DB.prepare(`INSERT OR REPLACE INTO daily_stats (date, agent_id, team_id, chats) VALUES ('2026-12-06', 'B', NULL, 3)`).run();
    await env.DB.prepare(`UPDATE agents SET team_id = NULL WHERE id = 'B'`).run();
    await env.DB.batch((await syncTeams({ ...env, PASSWORD_PEPPER: PEPPER }, { fetch: fakeIcx().fetch })).statements);
    expect(await env.DB.prepare(`SELECT t.name FROM daily_stats d JOIN teams t ON t.id = d.team_id WHERE d.agent_id = 'B'`).first()).toEqual({ name: 'India' });

    // Team members who had no chats yet are added as agents, in their team.
    expect(await env.DB.prepare(`SELECT a.name, t.name AS team FROM agents a JOIN teams t ON t.id = a.team_id WHERE a.agent_code = 'not-in-qa'`).first()).toEqual({ name: 'Mon C', team: 'CX' });

    // A second sync changes nothing.
    const again = await syncTeams({ ...env, PASSWORD_PEPPER: PEPPER }, { fetch: fakeIcx().fetch });
    expect(again.result).toMatchObject({ teamsCreated: 0, agentsAdded: 0, agentsAssigned: 0, agentsRenamed: 0 });

    // Every ICX team of an agent is kept: in teams of two currencies, the agent shows both and is found under either.
    const multi = await env.DB.prepare(`SELECT agent_id AS id, MIN(team_id) AS t1, MAX(team_id) AS t2 FROM agent_icx_teams GROUP BY agent_id HAVING COUNT(*) > 1`).first<{ id: string; t1: string; t2: string }>();
    expect(multi).toBeTruthy();
    const other = (await env.DB.prepare(`SELECT CASE WHEN team_id = ?2 THEN ?3 ELSE ?2 END AS t FROM agents WHERE id = ?1`).bind(multi!.id, multi!.t1, multi!.t2).first<{ t: string }>())!.t;
    await env.DB.batch([
      env.DB.prepare(`UPDATE teams SET workspace = 'INR' WHERE icx_team_id IS NOT NULL`),
      env.DB.prepare(`UPDATE teams SET workspace = 'PKR' WHERE id = ?1`).bind(other),
    ]);
    const boss = await loginAs('super_admin');
    const both = (await (await req(boss.cookie, '/api/agents?workspace=PKR')).json()) as { agents: { id: string; currencies: string }[] };
    expect(both.agents.find((a) => a.id === multi!.id)?.currencies).toBe('INR + PKR');
    const inr = (await (await req(boss.cookie, '/api/agents?workspace=INR')).json()) as { agents: { id: string }[] };
    expect(inr.agents.some((a) => a.id === multi!.id)).toBe(true);

    // Moved to another team by hand: the next sync keeps that team.
    const admin = await loginAs('super_admin');
    const pyt = (await env.DB.prepare(`SELECT id FROM teams WHERE name = 'PYT'`).first<{ id: string }>())!.id;
    expect((await req(admin.cookie, '/api/agents/A', { method: 'PATCH', json: { teamId: pyt } })).status).toBe(200);
    await env.DB.batch((await syncTeams({ ...env, PASSWORD_PEPPER: PEPPER }, { fetch: fakeIcx().fetch })).statements);
    expect(await env.DB.prepare(`SELECT t.name FROM agents a JOIN teams t ON t.id = a.team_id WHERE a.id = 'A'`).first()).toEqual({ name: 'PYT' });
  });

  it('deletes a team (agents keep no team) and an agent without chats only', async () => {
    const owner = (await loginAs('super_admin')).cookie;
    await env.DB.prepare(`INSERT INTO agents (id, agent_code, name, team_id) VALUES ('D', 'ag-d', 'Nobody', 't-hand')`).run();
    expect((await req(owner, '/api/teams/t-hand', { method: 'DELETE' })).status).toBe(200);
    expect(await env.DB.prepare(`SELECT team_id FROM agents WHERE id = 'D'`).first()).toEqual({ team_id: null });

    const blocked = await req(owner, '/api/agents/B', { method: 'DELETE' });
    expect(blocked.status).toBe(409);
    expect(((await blocked.json()) as { error: string }).error).toBe('AGENT_HAS_CHATS');
    expect((await req(owner, '/api/agents/D', { method: 'DELETE' })).status).toBe(200);
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM agents WHERE id = 'D'`).first()).toEqual({ n: 0 });

    const leader = (await loginAs('qa_reviewer')).cookie;
    expect((await req(leader, '/api/agents/C', { method: 'DELETE' })).status).toBe(403);
  });
});

describe('team history, bots and rebuilt stats', () => {
  it('keeps past results with the old team when an agent moves, and logs the move', async () => {
    const owner = (await loginAs('super_admin')).cookie;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO teams (id, name) VALUES ('th-a', 'Hist A'), ('th-b', 'Hist B')`),
      env.DB.prepare(`INSERT INTO agents (id, agent_code, name, team_id) VALUES ('TH', 'th-code', 'Mover', 'th-a')`),
      env.DB.prepare(`INSERT INTO daily_stats (date, agent_id, team_id, chats) VALUES ('2026-12-01', 'TH', 'th-a', 5)`),
    ]);
    expect((await req(owner, '/api/agents/TH', { method: 'PATCH', json: { teamId: 'th-b' } })).status).toBe(200);
    expect(await env.DB.prepare(`SELECT team_id FROM daily_stats WHERE agent_id = 'TH'`).first()).toEqual({ team_id: 'th-a' });
    const h = (await (await req(owner, '/api/agents/TH/team-history')).json()) as { history: { fromTeam: string; toTeam: string; source: string }[] };
    expect(h.history[0]).toMatchObject({ fromTeam: 'Hist A', toTeam: 'Hist B', source: 'manual' });
  });

  it('marks bots, keeps them out of reports, and rebuilds daily stats from stored results', async () => {
    const owner = (await loginAs('super_admin')).cookie;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO agents (id, agent_code, name, team_id) VALUES ('RB', 'rb-code', 'Rebuild agent', NULL)`),
      await insertSessionStatement({ id: 'rb-1', externalId: 'RB-1', agentId: 'RB', messages: sampleMessages(2) }),
    ]);
    await env.DB.prepare(`UPDATE chat_sessions SET qa_status = 'fail', qa_score = 80 WHERE id = 'rb-1'`).run();
    await env.DB.prepare(
      `INSERT INTO qa_findings (id, session_id, message_seq, rule_code, category, severity, finding_type, confidence, reason, rule_set_version) VALUES ('rbf', 'rb-1', 2, 'SOP-X-1', 'other', 'major', 'potential', 0.9, 'x', 1)`,
    ).run();
    const { rebuildDailyStats } = await import('../src/qa/rebuild');
    await rebuildDailyStats(env.DB);
    const date = (await env.DB.prepare(`SELECT conversation_date AS d FROM chat_sessions WHERE id = 'rb-1'`).first<{ d: string }>())!.d;
    expect(await env.DB.prepare(`SELECT chats, fail, major, findings FROM daily_stats WHERE agent_id = 'RB' AND date = ?1`).bind(date).first()).toEqual({ chats: 1, fail: 1, major: 1, findings: 1 });

    expect((await req(owner, '/api/agents/RB', { method: 'PATCH', json: { kind: 'bot' } })).status).toBe(200);
    const r = (await (await req(owner, `/api/reports/agent?from=${date}&to=${date}`)).json()) as { rows: { code: string }[] };
    expect(r.rows.map((x) => x.code)).not.toContain('rb-code');
    await rebuildDailyStats(env.DB);
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM daily_stats WHERE agent_id = 'RB'`).first()).toEqual({ n: 0 });
  });
});
