import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ChatMessage, ExecutableRule } from '@icx/shared';
import { runEngine } from '../src/qa/run';
import { insertSessionStatement, seedTeamAndAgent } from './fixtures';
import { loginAs, req } from './auth-helpers';

const rule = (code: string, severity: ExecutableRule['severity'], phrase: string, category: string): ExecutableRule => ({
  id: code,
  ruleCode: code,
  title: `Title ${code}`,
  sopDefined: true,
  category,
  severity,
  ruleType: 'forbidden_phrase',
  definition: { phrases: [phrase] } as never,
  recommendedReply: null,
});
const RULES = [rule('SOP-R-001', 'critical', 'free bonus', 'sop_violation'), rule('SOP-R-002', 'minor', 'wait', 'poor_customer_handling')];
const msgs = (day: number, text: string): ChatMessage[] => [
  { seq: 1, sender: 'customer', senderName: 'c', content: 'hi', sentAt: new Date(Date.UTC(2026, 9, day, 2)).toISOString() },
  { seq: 2, sender: 'agent', senderName: 'a', content: text, sentAt: new Date(Date.UTC(2026, 9, day, 2, 1)).toISOString() },
];
const R = 'from=2026-10-01&to=2026-10-31';

beforeAll(async () => {
  await seedTeamAndAgent('rpa');
  await seedTeamAndAgent('rpb');
  await env.DB.batch(
    RULES.map((r) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, category, default_severity, status) VALUES (?1, ?1, NULL, ?1, ?2, 0, 'other', 'minor', 'candidate')`,
      ).bind(r.id, r.title),
    ),
  );
  // Agent A: waits 3 times (repeat mistake), one free bonus (critical). Agent B: clean.
  const s: D1PreparedStatement[] = [];
  const add = async (id: string, agent: string, day: number, text: string) => s.push(await insertSessionStatement({ id, externalId: id.toUpperCase(), agentId: agent, messages: msgs(day, text) }));
  await add('rp-1', 'agent-rpa', 5, 'please wait');
  await add('rp-2', 'agent-rpa', 6, 'please wait');
  await add('rp-3', 'agent-rpa', 13, 'wait, a free bonus for you');
  await add('rp-4', 'agent-rpb', 13, 'done, thank you');
  await add('rp-5', 'agent-rpb', 20, 'all good');
  await env.DB.batch(s);
  await env.DB.prepare(`DELETE FROM rule_sets`).run();
  await env.DB.prepare(`INSERT INTO rule_sets (version, rule_ids_json, rules_snapshot_json) VALUES (1, ?1, ?2)`).bind(JSON.stringify(RULES.map((r) => r.id)), JSON.stringify(RULES)).run();
  await runEngine(env, { limit: 50 });
});

type Report = { title: string; columns: { key: string }[]; rows: Record<string, unknown>[]; totals: Record<string, unknown> | null; note: string | null };
const get = async (cookie: string, path: string) => (await (await req(cookie, `/api/reports/${path}`)).json()) as Report;

describe('QA reports', () => {
  it('filters by agent name, currency and finding filters', async () => {
    const { cookie } = await loginAs('qa_manager');
    await env.DB.prepare(`UPDATE teams SET workspace = 'INR' WHERE id = 'team-rpa'`).run();
    await env.DB.prepare(`UPDATE teams SET workspace = 'PKR' WHERE id = 'team-rpb'`).run();
    await env.DB.prepare(`UPDATE daily_stats SET team_id = (SELECT team_id FROM agents a WHERE a.id = daily_stats.agent_id)`).run();
    const pkr = await get(cookie, `daily?${R}&workspace=PKR`);
    expect(pkr.totals).toMatchObject({ chats: 2, findings: 0 });
    const names = await get(cookie, `agent?${R}&q=rpa`);
    expect(names.rows.map((r) => r.code)).toEqual(['Arpa']);
    // Finding filters: the SOP report counts only minor findings.
    const minor = await get(cookie, `sop?${R}&severity=minor`);
    expect(minor.rows.map((r) => [r.ruleCode, r.n])).toEqual([['SOP-R-002', 3]]);
    const notReviewed = await get(cookie, `critical?${R}&review=not_reviewed&workspace=INR`);
    expect(notReviewed.rows).toHaveLength(1);
    const confirmedOnly = await get(cookie, `critical?${R}&review=confirmed`);
    expect(confirmedOnly.rows).toHaveLength(0);
    const opts = (await (await req(cookie, '/api/reports/options')).json()) as { rules: { code: string }[]; currencies: string[] };
    expect(opts.rules.map((r) => r.code)).toEqual(['SOP-R-001', 'SOP-R-002']);
    expect(opts.currencies).toEqual(['INR', 'PKR']);
  });

  it('period reports add up to the dashboard', async () => {
    const { cookie } = await loginAs('qa_manager');
    const daily = await get(cookie, `daily?${R}&teamId=team-rpa`);
    expect(daily.rows.map((r) => [r.period, r.chats, r.findings])).toEqual([
      ['2026-10-13', 1, 2],
      ['2026-10-06', 1, 1],
      ['2026-10-05', 1, 1],
    ]);
    const weekly = await get(cookie, `weekly?${R}`);
    expect(weekly.rows.map((r) => [r.period, r.chats])).toEqual([
      ['2026-10-19', 1],
      ['2026-10-12', 2],
      ['2026-10-05', 2],
    ]);
    const monthly = await get(cookie, `monthly?${R}`);
    const dash = (await (await req(cookie, `/api/dashboard?${R}`)).json()) as { totals: { chats: number; passRate: number } };
    expect(monthly.rows[0]).toMatchObject({ period: '2026-10', chats: dash.totals.chats, fail: 1 });
    expect(monthly.totals!.chats).toBe(5);
  });

  it('agent, team, category and SOP reports', async () => {
    const { cookie } = await loginAs('qa_manager');
    const agents = await get(cookie, `agent?${R}`);
    const a = agents.rows.find((r) => r.name === 'Agent rpa')!;
    expect(a).toMatchObject({ chats: 3, fail: 1, critical: 1, minor: 3, drill: { agentId: 'agent-rpa' } });
    const teams = await get(cookie, `team?${R}`);
    expect(teams.rows.find((r) => r.name === 'Team rpb')).toMatchObject({ chats: 2, passRate: 1, agents: 1 });
    const cat = await get(cookie, `category?${R}`);
    expect(cat.rows.map((r) => [r.label, r.n])).toEqual([['Poor Customer Handling', 3], ['SOP Violation', 1]]);
    const sop = await get(cookie, `sop?${R}`);
    expect(sop.rows.map((r) => [r.ruleCode, r.title, r.n, r.agents])).toEqual([['SOP-R-002', 'Title SOP-R-002', 3, 1], ['SOP-R-001', 'Title SOP-R-001', 1, 1]]);
    expect(sop.note).toContain('40.0%'); // 2 of the 5 chats had no SOP violation
  });

  it('critical findings and repeat mistakes link to the exact message', async () => {
    const { cookie } = await loginAs('qa_manager');
    const crit = await get(cookie, `critical?${R}`);
    expect(crit.rows).toHaveLength(1);
    expect(crit.rows[0]).toMatchObject({ ruleCode: 'SOP-R-001', chat: { chatId: 'rp-3', seq: 2 }, matchedText: 'free bonus', human: '—' });
    const rep = await get(cookie, `repeat?${R}`);
    expect(rep.rows.map((r) => [r.agent, r.ruleCode, r.n])).toEqual([['Agent rpa', 'SOP-R-002', 3]]);
    // drill-down from the repeat row
    const d = (await (await req(cookie, `/api/reports/findings?${R}&agentId=agent-rpa&ruleCode=SOP-R-002`)).json()) as { rows: { chat: { chatId: string } }[] };
    expect(d.rows.map((r) => r.chat.chatId).sort()).toEqual(['rp-1', 'rp-2', 'rp-3']);
  });

  it('respects roles: viewers see summaries only; team leaders their team', async () => {
    const viewer = await loginAs('viewer');
    const list = (await (await req(viewer.cookie, '/api/reports')).json()) as { types: { type: string }[] };
    expect(list.types.map((t) => t.type)).toEqual(['daily', 'category', 'sop']);
    expect((await req(viewer.cookie, `/api/reports/agent?${R}`)).status).toBe(403);
    expect((await req(viewer.cookie, `/api/reports/findings?${R}`)).status).toBe(403);
    const leader = await loginAs('team_leader', { teamId: 'team-rpb' });
    const agents = await get(leader.cookie, `agent?${R}`);
    expect(agents.rows.map((r) => r.name)).toEqual(['Agent rpb']);
    expect((await get(leader.cookie, `critical?${R}`)).rows).toHaveLength(0);
    expect((await req(leader.cookie, '/api/reports/daily?from=2026-01-01&to=2027-06-01')).status).toBe(422);
  });

  it('records exports for the audit trail (reports.export)', async () => {
    const m = await loginAs('qa_manager');
    const r = await req(m.cookie, '/api/reports/exports', { method: 'POST', json: { type: 'agent', format: 'xlsx', from: '2026-10-01', to: '2026-10-31' } });
    expect(r.status).toBe(201);
    const row = await env.DB.prepare(`SELECT report_type, export_format FROM qa_reports ORDER BY created_at DESC LIMIT 1`).first();
    expect(row).toMatchObject({ report_type: 'agent', export_format: 'xlsx' });
    const viewer = await loginAs('viewer');
    expect((await req(viewer.cookie, '/api/reports/exports', { method: 'POST', json: { type: 'daily', format: 'pdf', from: '2026-10-01', to: '2026-10-31' } })).status).toBe(403);
  });

  it('QA mistake report: only confirmed findings are mistakes; rejected are listed; the agent type comes with the agent', async () => {
    const m = await loginAs('qa_manager');
    await env.DB.prepare(`UPDATE agents SET agent_type = 'outsource' WHERE id = 'agent-rpa'`).run();
    const fs = (await env.DB.prepare(`SELECT f.id FROM qa_findings f WHERE f.session_id IN ('rp-1','rp-2') ORDER BY f.session_id`).all<{ id: string }>()).results;
    expect(fs.length).toBeGreaterThanOrEqual(2);
    const rev = (id: string, fid: string, decision: string, at: string, comment: string | null = null) =>
      env.DB.prepare(`INSERT INTO qa_reviews (id, finding_id, session_id, reviewer_id, decision, comment, created_at) VALUES (?1, ?2, (SELECT session_id FROM qa_findings WHERE id = ?2), ?3, ?4, ?5, ?6)`).bind(
        id, fid, m.id, decision, comment, at,
      );
    await env.DB.batch([
      rev('qr-1', fs[0]!.id, 'confirmed', '2026-10-20T01:00:00.000Z'),
      // Confirmed, then rejected: the latest decision counts.
      rev('qr-2', fs[1]!.id, 'confirmed', '2026-10-20T01:00:00.000Z'),
      rev('qr-3', fs[1]!.id, 'rejected', '2026-10-20T02:00:00.000Z', 'Agent asked in Urdu'),
    ]);
    const r = (await (await req(m.cookie, `/api/reports/qa-report?${R}`)).json()) as {
      findings: { id: string; decision: string; comment: string | null; reviewer: string; title: string }[];
      agents: { id: string; agentType: string | null }[];
      chats: { agentId: string; n: number }[];
      pending: { agentId: string; n: number }[];
      prev: { from: string; to: string };
    };
    expect(r.findings.map((f) => [f.id, f.decision]).sort()).toEqual([[fs[0]!.id, 'confirmed'], [fs[1]!.id, 'rejected']].sort());
    expect(r.findings.find((f) => f.decision === 'rejected')?.comment).toBe('Agent asked in Urdu');
    expect(r.findings[0]!.title).toMatch(/^Title SOP-R-/);
    expect(r.agents.find((a) => a.id === 'agent-rpa')?.agentType).toBe('outsource');
    expect(r.chats.filter((c) => c.agentId === 'agent-rpa').reduce((a, c) => a + c.n, 0)).toBe(3);
    expect(r.pending.find((p) => p.agentId === 'agent-rpa')?.n).toBeGreaterThan(0);
    expect(r.prev).toEqual({ from: '2026-08-31', to: '2026-09-30' });
    expect(Array.isArray((r as unknown as { brandChats: unknown[] }).brandChats)).toBe(true);
    const viewer = await loginAs('viewer');
    expect((await req(viewer.cookie, `/api/reports/qa-report?${R}`)).status).toBe(403);
  });

  it('QA overview: found = confirmed + rejected + pending, the same in every group, and each number lists its findings', async () => {
    const m = await loginAs('qa_manager');
    const o = (await (await req(m.cookie, `/api/reports/overview?${R}`)).json()) as {
      totals: { chats: number; found: number; pending: number; confirmed: number; rejected: number; critical: number; major: number; minor: number };
      days: { date: string; found: number }[];
      groups: Record<string, { key: string; name: string; found: number; pending: number; confirmed: number; rejected: number; chats?: number }[]>;
    };
    const t = o.totals;
    const all = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM qa_findings f JOIN chat_sessions s ON s.id = f.session_id WHERE s.conversation_date BETWEEN '2026-10-01' AND '2026-10-31'`).first<{ n: number }>())!.n;
    expect(t.found).toBe(all);
    expect(t.confirmed + t.rejected + t.pending).toBe(t.found);
    expect(t.confirmed).toBe(1); // the earlier test confirmed one, and one was confirmed then rejected
    expect(t.rejected).toBe(1);
    expect(t.critical + t.major + t.minor).toBe(t.confirmed);
    expect(t.chats).toBeGreaterThan(0);
    expect(o.days).toHaveLength(31);
    for (const g of ['agent', 'team', 'rule', 'category', 'brand']) expect(o.groups[g]!.reduce((a, r) => a + r.found, 0)).toBe(t.found);
    expect(o.groups.rule!.some((r) => /^Title SOP-R-/.test(r.name))).toBe(true);
    const rpa = o.groups.agent!.find((r) => r.key === 'agent-rpa')!;
    expect(rpa.chats).toBe(3);
    // The findings behind a number.
    const list = async (qs: string) => ((await (await req(m.cookie, `/api/reports/overview/findings?${R}&${qs}`)).json()) as { rows: { status: string; title: string }[] }).rows;
    expect(await list('status=confirmed')).toHaveLength(1);
    expect((await list('status=rejected'))[0]!.status).toBe('rejected');
    expect(await list('status=pending')).toHaveLength(t.pending);
    expect(await list('status=found&group=agent&key=agent-rpa')).toHaveLength(rpa.found);
    // Team filter: no agent is Internal here.
    const internal = (await (await req(m.cookie, `/api/reports/overview?${R}&team=internal`)).json()) as { totals: { found: number } };
    expect(internal.totals.found).toBe((await env.DB.prepare(`SELECT COUNT(*) AS n FROM qa_findings f JOIN chat_sessions s ON s.id = f.session_id JOIN agents a ON a.id = s.agent_id WHERE s.conversation_date BETWEEN '2026-10-01' AND '2026-10-31' AND a.agent_type = 'internal'`).first<{ n: number }>())!.n);
    const viewer = await loginAs('viewer');
    expect((await req(viewer.cookie, `/api/reports/overview?${R}`)).status).toBe(403);
    expect((await req(m.cookie, `/api/reports/overview?from=2026-10-31&to=2026-10-01`)).status).toBe(422);
  });

  it('Reading check by agent: chats each agent had on one day', async () => {
    await env.DB.batch([
      await insertSessionStatement({ id: 'ra-1', externalId: 'RA-1', agentId: 'agent-rpa', source: 'icx' }),
      await insertSessionStatement({ id: 'ra-2', externalId: 'RA-2', agentId: 'agent-rpa', source: 'icx' }),
    ]);
    await env.DB.prepare(`UPDATE chat_sessions SET workspace = 'INR' WHERE id IN ('ra-1', 'ra-2')`).run();
    const day = (await env.DB.prepare(`SELECT conversation_date AS d FROM chat_sessions WHERE id = 'ra-1'`).first<{ d: string }>())!.d;
    const admin = await loginAs('super_admin');
    const r = await req(admin.cookie, `/api/reports/reading-agents?date=${day}`);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { total: number; agents: { chats: number; currency: string }[] };
    expect(body.total).toBe(2);
    expect(body.agents[0]).toMatchObject({ chats: 2, currency: 'INR' });
    expect((await req(admin.cookie, '/api/reports/reading-agents?date=17-12')).status).toBe(422);
  });
});
