import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { insertSessionStatement, seedTeamAndAgent } from './fixtures';
import { loginAs, req } from './auth-helpers';
import { icxCounts } from '../src/icx/counts';

let day = '';
beforeAll(async () => {
  await seedTeamAndAgent('rc');
  await env.DB.batch([
    await insertSessionStatement({ id: 'rc-1', externalId: 'RC-1', agentId: 'agent-rc', source: 'icx' }),
    await insertSessionStatement({ id: 'rc-2', externalId: 'RC-2', agentId: 'agent-rc', source: 'icx' }),
    env.DB.prepare(`UPDATE chat_sessions SET workspace = 'INR' WHERE id IN ('rc-1', 'rc-2')`),
  ]);
  day = (await env.DB.prepare(`SELECT conversation_date AS d FROM chat_sessions WHERE id = 'rc-1'`).first<{ d: string }>())!.d;
  const ms = Date.parse(`${day}T04:00:00Z`);
  await env.DB.batch([
    // ICX counted 20 chats that day (asked after the day ended, so final); 2 read, 1 bot-only skipped, 1 waiting.
    env.DB.prepare(`INSERT INTO icx_daily_counts (date, workspace_key, total, agent, bot, fetched_at) VALUES (?1, 'INR', 20, 12, 8, '2099-01-01T00:00:00Z')`).bind(day),
    env.DB.prepare(`INSERT INTO icx_daily_counts (date, workspace_key, total, agent, bot, fetched_at) VALUES (?1, 'PKR', 0, 0, 0, '2099-01-01T00:00:00Z')`).bind(day),
    env.DB.prepare(`INSERT INTO icx_queue (session_id, workspace_key, activity_ms, meta_json, status, last_error) VALUES ('q1', 'INR', ?1, '{}', 'done', 'skipped: bot-only chat'), ('q2', 'INR', ?1, '{}', 'pending', NULL)`).bind(ms),
  ]);
});

describe('reading check', () => {
  it('compares ICX Genie counts with chats read and shows what is missing', async () => {
    const { cookie } = await loginAs('super_admin');
    const r = await req(cookie, `/api/reports/reading?from=${day}&to=${day}`);
    expect(r.status).toBe(200);
    const body = (await r.json()) as { rows: Record<string, unknown>[]; note: string };
    expect(body.rows).toHaveLength(1); // one row per day, currencies together
    expect(body.rows[0]).toMatchObject({ inIcx: 20, read: 3, readAgent: 2, readBot: 1, waiting: 1, missing: 9, botNotSeen: 7, result: '9 missing' }); // 12 agent − 2 read − 1 waiting; bot-only apart
    const pkr = (await (await req(cookie, `/api/reports/reading?from=${day}&to=${day}&workspace=PKR`)).json()) as { rows: Record<string, unknown>[] };
    expect(pkr.rows[0]).toMatchObject({ inIcx: 0, read: 0, result: 'Complete' });
    expect(body.note).toContain('Reading speed: 10 chats a minute');
    const list = (await (await req(cookie, '/api/reports')).json()) as { types: { type: string }[] };
    expect(list.types.map((t) => t.type)).toContain('reading');
  });

  it('asks ICX only for days it does not have yet, and reads the Conversation Report answer', async () => {
    const asked: string[] = [];
    const fake = async (url: string) => {
      asked.push(url);
      if (url.includes('/auth/sign-in')) return new Response(JSON.stringify({ data: { access_token: 'tok' } }), { status: 200 });
      return new Response(JSON.stringify({ statusCode: 200, data: { timezone: '+08:00', total_conversations: 2747, agent_handled_conversations: 1600, bot_only_conversations: 1147 } }), { status: 200 });
    };
    // Without a Genie account the error is reported, nothing breaks.
    const none = await icxCounts(env as never, ['2026-11-01'], ['INR'], { fetch: fake as never });
    expect(none.errors[0]).toMatch(/Genie account/);
    expect(none.counts).toHaveLength(0);
    const cached = await icxCounts(env as never, [day], ['INR'], { fetch: fake as never });
    expect(cached.counts[0]).toMatchObject({ total: 20 });
    expect(asked.filter((u) => u.includes('/reports/'))).toHaveLength(0);
  });

  it('asks ICX again for a day until it was asked 3 days after the day ended', async () => {
    await env.DB.batch([
      // Asked 2 hours after the day ended: ICX may still have been counting, so it is asked again.
      env.DB.prepare(`INSERT INTO icx_daily_counts (date, workspace_key, total, agent, bot, fetched_at) VALUES ('2026-11-02', 'INR', 2501, 1071, 1430, '2026-11-02T18:00:00Z')`),
      // Asked 4 days after: kept.
      env.DB.prepare(`INSERT INTO icx_daily_counts (date, workspace_key, total, agent, bot, fetched_at) VALUES ('2026-11-03', 'INR', 5794, 2585, 3209, '2026-11-07T18:00:00Z')`),
    ]);
    const fake = async () => new Response('{}', { status: 200 });
    const early = await icxCounts(env as never, ['2026-11-02'], ['INR'], { fetch: fake as never });
    expect(early.errors[0]).toMatch(/Genie account/); // it tried to ask ICX again (no account in tests)
    const final = await icxCounts(env as never, ['2026-11-03'], ['INR'], { fetch: fake as never });
    expect(final.errors).toHaveLength(0);
    expect(final.counts[0]).toMatchObject({ total: 5794 });
  });
});

describe('agent presence from ICX', () => {
  it('reads online status and last activity from a members list entry', async () => {
    const { parseMember } = await import('../src/icx/presence');
    expect(parseMember({ id: 'f377f0c3-13d4-46c8-a597-f3d67b0894a8', is_online: true, last_active: '2026-12-05T03:08:57.283Z' })).toEqual({
      id: 'f377f0c3-13d4-46c8-a597-f3d67b0894a8',
      online: true,
      lastActive: '2026-12-05T03:08:57.283Z',
    });
    expect(parseMember({ member: { id: 'abc-123', is_online: false } })?.online).toBe(false);
    // On duty decides, not "online" (bots and off-duty members are often online).
    expect(parseMember({ id: 'abc-124', is_online: true, is_onduty: false })?.online).toBe(false);
    expect(parseMember({ member: { id: 'abc-125', is_online: true, is_onduty: true } })?.online).toBe(true);
    expect(parseMember({ name: 'no id' })).toBeNull();
  });

  it('teams show agents (no bots) and how many are online', async () => {
    await env.DB.batch([
      env.DB.prepare(`UPDATE agents SET icx_online = 1, icx_last_active = '2026-12-10T05:00:00Z' WHERE id = 'agent-rc'`),
      env.DB.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('presence_at', '2026-12-10T05:00:00Z')`),
    ]);
    const { cookie } = await loginAs('super_admin');
    const t = (await (await req(cookie, '/api/teams')).json()) as { teams: { id: string; agentCount: number; onlineNow: number }[]; presenceAt: string };
    expect(t.presenceAt).toBe('2026-12-10T05:00:00Z');
    expect(t.teams.find((x) => x.id === 'team-rc')).toMatchObject({ agentCount: 1, onlineNow: 1 });
    const a = (await (await req(cookie, '/api/agents?teamId=team-rc')).json()) as { agents: { online: number; lastActive: string }[] };
    expect(a.agents[0]).toMatchObject({ online: 1, lastActive: '2026-12-10T05:00:00Z' });
  });
});

describe('duplicate rules', () => {
  it('the same rule twice is checked once (the older copy)', async () => {
    const { publishRuleSet } = await import('../src/sop/publish');
    const def = JSON.stringify({ phrases: ['zzdup'], scope: 'any', ignoreNegated: true });
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO sop_rules (id, rule_code, stable_key, title, sop_defined, category, default_severity, rule_type, definition_json, status, created_at) VALUES ('dup-1', 'GEN-901', 'dup1', 'Dup check', 0, 'sop_violation', 'minor', 'forbidden_phrase', ?1, 'approved', '2026-12-01T00:00:00Z')`).bind(def),
      env.DB.prepare(`INSERT INTO sop_rules (id, rule_code, stable_key, title, sop_defined, category, default_severity, rule_type, definition_json, status, created_at) VALUES ('dup-2', 'GEN-902', 'dup2', 'dup check ', 0, 'sop_violation', 'minor', 'forbidden_phrase', ?1, 'approved', '2026-12-10T00:00:00Z')`).bind(def),
    ]);
    await publishRuleSet(env.DB, null);
    const rs = await env.DB.prepare(`SELECT rules_snapshot_json AS j FROM rule_sets ORDER BY version DESC LIMIT 1`).first<{ j: string }>();
    const codes = (JSON.parse(rs!.j) as { ruleCode: string }[]).map((r) => r.ruleCode);
    expect(codes).toContain('GEN-901');
    expect(codes).not.toContain('GEN-902');
  });
});

describe('SOP corrected: unreviewed chats are checked again', () => {
  it('a changed or removed rule is queued for re-check', async () => {
    const { publishRuleSet } = await import('../src/sop/publish');
    await env.DB.prepare(`DELETE FROM icx_state WHERE key IN ('recheck_rule_codes', 'recheck_rule_cursor')`).run();
    await env.DB.prepare(
      `INSERT INTO sop_rules (id, rule_code, stable_key, title, sop_defined, category, default_severity, rule_type, definition_json, status) VALUES ('chg-1', 'GEN-950', 'chg1', 'Change me', 0, 'sop_violation', 'minor', 'forbidden_phrase', ?1, 'approved')`,
    ).bind(JSON.stringify({ phrases: ['qqold'], scope: 'any', ignoreNegated: true })).run();
    await publishRuleSet(env.DB, null);
    await env.DB.prepare(`DELETE FROM icx_state WHERE key = 'recheck_rule_codes'`).run();
    await env.DB.prepare(`UPDATE sop_rules SET definition_json = ?1 WHERE id = 'chg-1'`).bind(JSON.stringify({ phrases: ['qqnew'], scope: 'any', ignoreNegated: true })).run();
    await publishRuleSet(env.DB, null);
    const v = await env.DB.prepare(`SELECT value FROM icx_state WHERE key = 'recheck_rule_codes'`).first<{ value: string }>();
    expect(v?.value.split(',')).toContain('GEN-950');
  });
});

describe('opening a chat checked with older rules', () => {
  it('is checked again with the current SOP when nobody reviewed it', async () => {
    await env.DB.batch([
      env.DB.prepare(`UPDATE chat_sessions SET qa_status = 'review', rule_set_version = 1, finding_count = 1, reviewed_at = NULL, human_status = NULL WHERE id = 'rc-2'`),
      env.DB.prepare(
        `INSERT INTO qa_findings (id, session_id, message_seq, rule_code, category, severity, finding_type, confidence, reason, rule_set_version)
         VALUES ('rc-old-f', 'rc-2', 1, 'SOP-GONE-001', 'sop_violation', 'major', 'potential', 0.7, 'old rule', 1)`,
      ),
    ]);
    const { cookie } = await loginAs('super_admin');
    const d = (await (await req(cookie, '/api/chats/rc-2')).json()) as { ai: { ruleSetVersion: number }; findings: { ruleCode: string }[] };
    const latest = await env.DB.prepare(`SELECT MAX(version) AS v FROM rule_sets`).first<{ v: number }>();
    expect(d.ai.ruleSetVersion).toBe(latest!.v);
    expect(d.findings.map((f) => f.ruleCode)).not.toContain('SOP-GONE-001');
  });
});
