import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { loginAs, req } from './auth-helpers';

interface Dash {
  totals: Record<string, number | null>;
  previous: Record<string, number | null>;
  trend: { date: string; chats: number; critical: number; passRate: number | null }[];
  categories: { category: string; count: number }[];
  agents: { agentId: string; chats: number; avgScore: number | null; critical: number }[] | null;
}

beforeAll(async () => {
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO teams (id, name) VALUES ('dt-a', 'Dash A'), ('dt-b', 'Dash B')`),
    env.DB.prepare(`INSERT INTO agents (id, agent_code, name, team_id) VALUES ('da-1', 'D1', 'Ann', 'dt-a'), ('da-2', 'D2', 'Bo', 'dt-b')`),
    // date, agent, team, chats, pass, fail, review, findings, critical, major, minor, ofi, sop_checks, sop_violations, score_sum, categories
    env.DB.prepare(
      `INSERT INTO daily_stats (date, agent_id, team_id, chats, pass, fail, review, findings, critical, major, minor, ofi, sop_checks, sop_violations, score_sum, by_category_json) VALUES
       ('2026-11-10', 'da-1', 'dt-a', 10, 7, 2, 1, 5, 1, 2, 2, 0, 10, 3, 850, '{"wrong_information":3,"missing_greeting":2}'),
       ('2026-11-11', 'da-1', 'dt-a', 10, 10, 0, 0, 1, 0, 0, 1, 0, 10, 0, 995, '{"missing_greeting":1}'),
       ('2026-11-11', 'da-2', 'dt-b', 20, 15, 5, 0, 8, 2, 4, 2, 0, 20, 6, 1600, '{"wrong_information":5,"sop_violation":3}'),
       ('2026-11-05', 'da-1', 'dt-a', 4, 4, 0, 0, 0, 0, 0, 0, 0, 4, 0, 400, '{}')`,
    ),
  ]);
});

const get = async (cookie: string, qs: string) => (await (await req(cookie, `/api/dashboard?${qs}`)).json()) as Dash;

describe('GET /api/dashboard', () => {
  it('sums the selected period, fills empty days, and ranks categories', async () => {
    const qa = await loginAs('qa_manager');
    const d = await get(qa.cookie, 'from=2026-11-10&to=2026-11-12');
    expect(d.totals).toMatchObject({ chats: 40, agents: 2, pass: 32, fail: 7, review: 1, findings: 14, critical: 3, major: 6, minor: 5 });
    expect(d.totals.passRate).toBeCloseTo(32 / 40);
    expect(d.totals.sopCompliance).toBeCloseTo(1 - 9 / 40);
    expect(d.totals.avgScore).toBeCloseTo(3445 / 40);
    expect(d.trend.map((t) => t.date)).toEqual(['2026-11-10', '2026-11-11', '2026-11-12']);
    expect(d.trend[2]).toMatchObject({ chats: 0, critical: 0, passRate: null });
    expect(d.categories[0]).toEqual({ category: 'wrong_information', count: 8 });
    expect(d.agents?.map((a) => a.agentId)).toEqual(['da-2', 'da-1']);
  });

  it('compares with the previous period of the same length', async () => {
    const qa = await loginAs('qa_manager');
    const d = await get(qa.cookie, 'from=2026-11-08&to=2026-11-11');
    expect(d.previous.chats).toBe(4); // 2026-11-04..07
  });

  it('filters by team and agent', async () => {
    const qa = await loginAs('qa_manager');
    expect((await get(qa.cookie, 'from=2026-11-01&to=2026-11-30&teamId=dt-b')).totals.chats).toBe(20);
    expect((await get(qa.cookie, 'from=2026-11-01&to=2026-11-30&agentId=da-1')).totals.chats).toBe(24);
  });

  it('team leaders only ever see their own team', async () => {
    const lead = await loginAs('team_leader', { teamId: 'dt-a' });
    expect((await get(lead.cookie, 'from=2026-11-01&to=2026-11-30')).totals.chats).toBe(24);
    expect((await get(lead.cookie, 'from=2026-11-01&to=2026-11-30&teamId=dt-b')).totals.chats).toBe(0);
  });

  it('summary-only viewers get totals but no per-agent figures', async () => {
    const v = await loginAs('viewer');
    const d = await get(v.cookie, 'from=2026-11-01&to=2026-11-30');
    expect(d.totals.chats).toBe(44);
    expect(d.agents).toBeNull();
  });

  it('rejects reversed or overly long ranges', async () => {
    const qa = await loginAs('qa_manager');
    expect((await req(qa.cookie, '/api/dashboard?from=2026-11-10&to=2026-11-01')).status).toBe(422);
    expect((await req(qa.cookie, '/api/dashboard?from=2024-01-01&to=2026-01-01')).status).toBe(422);
  });
});
