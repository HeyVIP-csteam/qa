import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ChatMessage, ExecutableRule } from '@icx/shared';
import { app } from '../src/app';
import { recheckChat, runEngine } from '../src/qa/run';
import { insertSessionStatement, seedTeamAndAgent } from './fixtures';
import { loginAs, req } from './auth-helpers';

const rule = (code: string, severity: ExecutableRule['severity'], ruleType: ExecutableRule['ruleType'], definition: unknown, category = 'sop_violation'): ExecutableRule => ({
  id: code,
  ruleCode: code,
  title: code,
  sopDefined: !code.startsWith('GEN'),
  category,
  severity,
  ruleType,
  definition: definition as never,
  recommendedReply: code === 'SOP-E-001' ? 'Never promise bonuses.' : null,
});
const RULES_V1 = [
  rule('SOP-E-001', 'critical', 'forbidden_phrase', { phrases: ['free bonus'] }),
  rule('GEN-CLOSING', 'minor', 'required_phrase', { phrases: ['anything else'], scope: 'last' }, 'missing_closing'),
];
const publish = (rules: ExecutableRule[]) =>
  env.DB.prepare(`INSERT INTO rule_sets (version, rule_ids_json, rules_snapshot_json) SELECT COALESCE(MAX(version), 0) + 1, ?1, ?2 FROM rule_sets`)
    .bind(JSON.stringify(rules.map((r) => r.id)), JSON.stringify(rules))
    .run();

const msgs = (...t: [ChatMessage['sender'], string][]): ChatMessage[] =>
  t.map(([sender, content], i) => ({ seq: i + 1, sender, senderName: sender, content, sentAt: new Date(Date.UTC(2026, 10, 20, 3, 0, i * 30)).toISOString() }));

beforeAll(async () => {
  await seedTeamAndAgent('eng');
  // rule ids must exist for the qa_findings foreign key
  await env.DB.batch(
    ['SOP-E-001', 'SOP-E-002'].map((id) =>
      env.DB.prepare(
        `INSERT OR IGNORE INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, category, default_severity, status) VALUES (?1, ?1, NULL, ?1, ?1, 0, 'other', 'minor', 'candidate')`,
      ).bind(id),
    ),
  );
  await env.DB.prepare(`INSERT OR IGNORE INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, category, default_severity, status) VALUES ('GEN-CLOSING', 'GEN-CLOSING', NULL, 'x', 'x', 0, 'other', 'minor', 'candidate')`).run();
  await env.DB.batch([
    await insertSessionStatement({ id: 'eng-1', externalId: 'ENG-1', agentId: 'agent-eng', messages: msgs(['customer', 'hi'], ['agent', 'Hello! Anything else?']) }),
    await insertSessionStatement({ id: 'eng-2', externalId: 'ENG-2', agentId: 'agent-eng', messages: msgs(['customer', 'bonus?'], ['agent', 'Yes, a FREE bonus for you']) }),
    await insertSessionStatement({ id: 'eng-3', externalId: 'ENG-3', agentId: 'agent-eng', messages: msgs(['customer', 'hi'], ['agent', 'Done.']) }),
  ]);
});

const stats = () =>
  env.DB.prepare(`SELECT chats, pass, fail, review, findings, critical, minor, sop_violations AS sopV, score_sum AS scoreSum, by_category_json AS cats, rule_hits_json AS hits, team_id AS team FROM daily_stats WHERE date = '2026-11-20' AND agent_id = 'agent-eng'`).first<Record<string, unknown>>();

describe('QA engine run', () => {
  it('does nothing until rules are in effect', async () => {
    await env.DB.prepare(`DELETE FROM rule_sets`).run();
    expect(await runEngine(env)).toMatchObject({ ran: false, reason: 'no_rules' });
    expect((await env.DB.prepare(`SELECT qa_status FROM chat_sessions WHERE id = 'eng-1'`).first<{ qa_status: string }>())!.qa_status).toBe('pending');
  });

  it('checks waiting chats, stores findings and results, and fills the dashboard figures', async () => {
    await publish(RULES_V1);
    const r = await runEngine(env, { limit: 50 });
    expect(r.ran).toBe(true);
    const rows = await env.DB.prepare(`SELECT id, qa_status, qa_score, finding_count, critical_count, rule_set_version FROM chat_sessions WHERE id LIKE 'eng-%' ORDER BY id`).all();
    expect(rows.results.map((x) => [x.id, x.qa_status, x.qa_score, x.finding_count, x.critical_count])).toEqual([
      ['eng-1', 'pass', 100, 0, 0],
      ['eng-2', 'fail', 60, 2, 1],
      ['eng-3', 'pass', 100, 1, 0], // missing closing: a Minor "potential" finding, no deduction
    ]);
    const f = await env.DB.prepare(`SELECT rule_code, message_seq, severity, finding_type, matched_text, recommended_reply, sop_defined FROM qa_findings WHERE session_id = 'eng-2' ORDER BY rule_code DESC`).all();
    expect(f.results[0]).toMatchObject({ rule_code: 'SOP-E-001', message_seq: 2, severity: 'critical', finding_type: 'confirmed', matched_text: 'free bonus', recommended_reply: 'Never promise bonuses.', sop_defined: 1 });
    const s = (await stats())!;
    expect(s).toMatchObject({ chats: 3, pass: 2, fail: 1, review: 0, findings: 3, critical: 1, minor: 2, sopV: 1, scoreSum: 260, team: 'team-eng' });
    expect(JSON.parse(String(s.cats))).toEqual({ sop_violation: 1, missing_closing: 2 });
    expect(JSON.parse(String(s.hits))).toEqual({ 'SOP-E-001': 1, 'GEN-CLOSING': 2 });
    expect(await runEngine(env)).toMatchObject({ ran: true, reason: 'nothing_to_do', checked: 0 });
  });

  it('re-checks a chat with new rules and corrects the dashboard figures', async () => {
    await publish([...RULES_V1, rule('SOP-E-002', 'major', 'forbidden_phrase', { phrases: ['done.'] })]);
    const r = await recheckChat(env, 'eng-3');
    expect(r).toMatchObject({ status: 'pass', score: 85, findings: 2 });
    const s = (await stats())!;
    expect(s).toMatchObject({ chats: 3, pass: 2, fail: 1, findings: 4, minor: 2, sopV: 2, scoreSum: 245 });
    expect(JSON.parse(String(s.hits))).toEqual({ 'SOP-E-001': 1, 'GEN-CLOSING': 2, 'SOP-E-002': 1 });
    const v = await env.DB.prepare(`SELECT rule_set_version FROM chat_sessions WHERE id = 'eng-3'`).first<{ rule_set_version: number }>();
    const latest = await env.DB.prepare(`SELECT MAX(version) AS v FROM rule_sets`).first<{ v: number }>();
    expect(v!.rule_set_version).toBe(latest!.v);
  });

  it('refuses to re-check once a person reviewed its findings; needs qa.reevaluate', async () => {
    const reviewer = await loginAs('qa_reviewer');
    const fid = (await env.DB.prepare(`SELECT id FROM qa_findings WHERE session_id = 'eng-2' LIMIT 1`).first<{ id: string }>())!.id;
    await req(reviewer.cookie, `/api/chats/eng-2/findings/${fid}/reviews`, { method: 'POST', json: { decision: 'confirmed' } });
    const r = await req(reviewer.cookie, '/api/chats/eng-2/recheck', { method: 'POST' });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: 'CHAT_FINDINGS_REVIEWED' });
    const leader = await loginAs('team_leader', { teamId: 'team-eng' });
    expect((await req(leader.cookie, '/api/chats/eng-1/recheck', { method: 'POST' })).status).toBe(403);
    expect((await req(reviewer.cookie, '/api/chats/eng-1/recheck', { method: 'POST' })).status).toBe(200);
  });

  it('the trigger endpoint needs the trigger key; the dashboard shows the results', async () => {
    expect((await app.request('/api/qa/run', { method: 'POST', headers: { authorization: 'Bearer wrong' } }, env)).status).toBe(401);
    const m = await loginAs('qa_manager');
    const d = (await (await req(m.cookie, '/api/dashboard?from=2026-11-20&to=2026-11-20')).json()) as { totals: { chats: number } };
    expect(d.totals.chats).toBeGreaterThanOrEqual(3);
    const st = (await (await req(m.cookie, '/api/qa/status')).json()) as { ruleSet: { ruleCount: number } };
    expect(st.ruleSet.ruleCount).toBe(3);
  });
});
