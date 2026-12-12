import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { insertSessionStatement, sampleMessages, seedTeamAndAgent } from './fixtures';
import { loginAs, req } from './auth-helpers';

// Two teams; chats ending on consecutive minutes so ordering and paging are predictable.
beforeAll(async () => {
  await seedTeamAndAgent('mon-a');
  await seedTeamAndAgent('mon-b');
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < 60; i++) {
    const base = Date.UTC(2026, 11, 3, 0, i, 0);
    const msgs = sampleMessages(4).map((m, k) => ({ ...m, sentAt: new Date(base + k * 1000).toISOString() }));
    stmts.push(await insertSessionStatement({ id: `mon-${i}`, externalId: `MON-${String(i).padStart(3, '0')}`, agentId: i % 2 ? 'agent-mon-b' : 'agent-mon-a', messages: msgs }));
  }
  await env.DB.batch(stmts);
  await env.DB.batch([
    env.DB.prepare(`UPDATE chat_sessions SET qa_status = 'review', qa_score = 72, finding_count = 2, critical_count = 1, workspace = 'INR' WHERE id = 'mon-58'`),
    env.DB.prepare(`UPDATE chat_sessions SET qa_status = 'pass', qa_score = 100, workspace = 'PKR' WHERE id = 'mon-56'`),
    env.DB.prepare(
      `INSERT INTO qa_findings (id, session_id, message_seq, rule_code, category, severity, finding_type, confidence, matched_text, reason, rule_set_version)
       VALUES ('f-1', 'mon-58', 2, 'SOP-REFUND-007', 'wrong_information', 'critical', 'confirmed', 0.95, 'refund in 3 days', 'SOP says 7 working days.', 1),
              ('f-2', 'mon-58', 4, 'SOP-CLOSE-001', 'missing_closing', 'minor', 'potential', 0.6, NULL, 'No closing line.', 1)`,
    ),
  ]);
});

describe('chat list', () => {
  it('pages newest first with a cursor and shows a last-message preview', async () => {
    const { cookie } = await loginAs('qa_reviewer');
    const p1 = (await (await req(cookie, '/api/chats?from=2026-12-03&to=2026-12-03')).json()) as { chats: { externalChatId: string; preview: string }[]; nextCursor: string };
    expect(p1.chats).toHaveLength(50);
    expect(p1.chats[0]!.externalChatId).toBe('MON-059');
    expect(p1.chats[0]!.preview).toContain('answer');
    const p2 = (await (await req(cookie, `/api/chats?from=2026-12-03&to=2026-12-03&cursor=${encodeURIComponent(p1.nextCursor)}`)).json()) as { chats: { externalChatId: string }[]; nextCursor: string | null };
    expect(p2.chats.map((c) => c.externalChatId)).toEqual(Array.from({ length: 10 }, (_, i) => `MON-${String(9 - i).padStart(3, '0')}`));
    expect(p2.nextCursor).toBeNull();
  });

  it('filters by status, workspace and search', async () => {
    const { cookie } = await loginAs('qa_manager');
    const get = async (qs: string) => ((await (await req(cookie, `/api/chats?${qs}`)).json()) as { chats: { id: string }[] }).chats.map((c) => c.id);
    expect(await get('status=needs_review')).toContain('mon-58');
    expect(await get('status=critical')).toEqual(['mon-58']);
    expect(await get('workspace=PKR')).toEqual(['mon-56']);
    expect(await get('q=MON-010')).toEqual(['mon-10']);
    expect(await get('severity=critical')).toContain('mon-58');
    expect(await get('severity=critical')).not.toContain('mon-10');
    expect((await req(cookie, '/api/chats?severity=bad')).status).toBe(422);
  });

  it('team leaders only see their own team, also by direct link', async () => {
    const { cookie } = await loginAs('team_leader', { teamId: 'team-mon-a' });
    const list = (await (await req(cookie, '/api/chats?from=2026-12-03&to=2026-12-03')).json()) as { chats: { agentId: string }[] };
    expect(list.chats.length).toBeGreaterThan(0);
    expect(new Set(list.chats.map((c) => c.agentId))).toEqual(new Set(['agent-mon-a']));
    expect((await req(cookie, '/api/chats/mon-1')).status).toBe(404); // team B
    expect((await req(cookie, '/api/chats/mon-58')).status).toBe(200);
  });

  it('viewers (summary only) cannot open chats', async () => {
    const { cookie } = await loginAs('viewer');
    expect((await req(cookie, '/api/chats')).status).toBe(403);
  });
});

describe('chat detail and human review', () => {
  it('returns messages, AI findings and an empty human verdict', async () => {
    const { cookie } = await loginAs('qa_reviewer');
    const d = (await (await req(cookie, '/api/chats/mon-58')).json()) as {
      messages: { seq: number }[];
      ai: { status: string; score: number };
      human: { status: string | null };
      findings: { id: string; messageSeq: number; human: { decision: string | null } }[];
      can: { review: boolean; override: boolean };
    };
    expect(d.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect(d.ai).toMatchObject({ status: 'review', score: 72 });
    expect(d.human.status).toBeNull();
    expect(d.findings.map((f) => [f.id, f.messageSeq])).toEqual([['f-1', 2], ['f-2', 4]]);
    expect(d.can).toEqual({ review: true, override: false, recheck: true, aiReview: true });
  });

  it('records confirm / severity change / reject as append-only history; AI data unchanged', async () => {
    const { cookie } = await loginAs('qa_reviewer');
    const post = (fid: string, json: unknown) => req(cookie, `/api/chats/mon-58/findings/${fid}/reviews`, { method: 'POST', json });
    expect((await post('f-1', { decision: 'confirmed' })).status).toBe(201);
    expect((await post('f-1', { decision: 'severity_changed', newSeverity: 'major', comment: 'Customer was not affected' })).status).toBe(201);
    expect((await post('f-2', { decision: 'rejected' })).status).toBe(422); // reason required
    expect((await post('f-2', { decision: 'rejected', comment: 'Closing was sent as a template' })).status).toBe(201);
    expect((await post('nope', { decision: 'confirmed' })).status).toBe(404);

    const d = (await (await req(cookie, '/api/chats/mon-58')).json()) as {
      findings: { id: string; severity: string; human: { decision: string | null; severity: string | null }; reviews: { decision: string; reviewer: string }[] }[];
      human: { reviewedAt: string | null };
      ai: { status: string };
    };
    const f1 = d.findings.find((f) => f.id === 'f-1')!;
    expect(f1.severity).toBe('critical'); // AI value is kept
    expect(f1.human).toEqual({ decision: 'confirmed', severity: 'major' });
    expect(f1.reviews.map((r) => r.decision)).toEqual(['confirmed', 'severity_changed']);
    expect(d.findings.find((f) => f.id === 'f-2')!.human.decision).toBe('rejected');
    expect(d.human.reviewedAt).not.toBeNull();
    expect(d.ai.status).toBe('review');
    // Reviews cannot be edited or deleted.
    await expect(env.DB.prepare(`UPDATE qa_reviews SET comment = 'x'`).run()).rejects.toThrow(/append-only/);
    const audit = await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE entity_type = 'qa_finding'`).first<{ n: number }>();
    expect(audit!.n).toBeGreaterThanOrEqual(3);
  });

  it('only users with qa.override_session can override the chat verdict, with a reason', async () => {
    const reviewer = await loginAs('qa_reviewer');
    const manager = await loginAs('qa_manager');
    const post = (cookie: string, json: unknown) => req(cookie, '/api/chats/mon-56/reviews', { method: 'POST', json });
    expect((await post(reviewer.cookie, { decision: 'overridden', newStatus: 'fail', overrideReason: 'x' })).status).toBe(403);
    expect((await post(manager.cookie, { decision: 'overridden', newStatus: 'fail' })).status).toBe(422);
    expect((await post(manager.cookie, { decision: 'overridden', newStatus: 'fail', overrideReason: 'Agent promised a bonus not in SOP' })).status).toBe(201);
    const d = (await (await req(manager.cookie, '/api/chats/mon-56')).json()) as { ai: { status: string }; human: { status: string; reviewedBy: string }; chatReviews: { decision: string; overrideReason: string }[] };
    expect(d.ai.status).toBe('pass');
    expect(d.human.status).toBe('fail');
    expect(d.chatReviews[0]).toMatchObject({ decision: 'overridden', overrideReason: 'Agent promised a bonus not in SOP' });
    const list = (await (await req(manager.cookie, '/api/chats?status=overridden')).json()) as { chats: { id: string }[] };
    expect(list.chats.map((c) => c.id)).toContain('mon-56');
    // A reviewer can still comment.
    expect((await post(reviewer.cookie, { decision: 'commented', comment: 'Agreed' })).status).toBe(201);
  });

  it('team leaders can read but not review', async () => {
    const { cookie } = await loginAs('team_leader', { teamId: 'team-mon-a' });
    expect((await req(cookie, '/api/chats/mon-58/findings/f-1/reviews', { method: 'POST', json: { decision: 'confirmed' } })).status).toBe(403);
  });
});

describe('review of a finding that got a new ID', () => {
  it('reaches the same finding by rule and message', async () => {
    const { cookie } = await loginAs('qa_reviewer');
    const rc = await env.DB.prepare(`SELECT session_id, rule_code, message_seq FROM qa_findings WHERE id = 'f-2'`).first<{ session_id: string; rule_code: string; message_seq: number }>();
    if (!rc) return; // fixture not present in this order
    const r = await req(cookie, `/api/chats/mon-58/findings/old-id/reviews`, { method: 'POST', json: { decision: 'commented', comment: 'same finding', ruleCode: rc.rule_code, messageSeq: rc.message_seq } });
    expect(r.status).toBe(201);
  });
});
