import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { IcxClient } from '../src/icx/client';
import { formAnswers, mediaOf, isMenuChoice, mayHoldForm, resolveSide, senderTypeFor, plainText, summarizeFields } from '../src/icx/extract';
import { STATE_KEYS, openJson, sealJson } from '../src/icx/secrets';
import { queueReread, queueSettleRereads, runSync, saveBackfillStatement } from '../src/icx/sync';
import { loginAs, req } from './auth-helpers';

const PEPPER = 'test-pepper-0123456789';
const INR = 'd27fa953-9e8e-4957-a6be-930405ab80cf';
const PKR = 'cd812f84-7279-4bb9-9d91-a47acf69f263';
const T0 = Date.parse('2026-12-05T10:00:00Z');
const NOW = Date.parse('2026-12-06T02:00:00Z');

interface FakeSession {
  id: string;
  ws: string;
  status: string;
  customer: string;
  assignee: string;
  last: number;
  msgs: Record<string, unknown>[];
  /** Not in the chat list (ICX lists only each player's latest chat). */
  hidden?: boolean;
  /** Messages of the player's other chats that come with this chat's history. */
  history?: Record<string, unknown>[];
}

/** A small fake of the Genie backend, shaped like the responses the busy-message script handles. */
function fakeIcx(sessions: FakeSession[], opts: { password?: string; users?: Record<string, string>; team?: string } = {}) {
  const log: string[] = [];
  let tokenN = 0;
  const valid = new Set<string>();
  const fetchFn = async (url: string, init?: RequestInit): Promise<Response> => {
    const u = new URL(url);
    const path = u.pathname.replace('/api/v1', '');
    log.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/auth/sign-in') {
      const b = JSON.parse(String(init?.body));
      if (b.password !== (opts.password ?? 'secret')) return new Response('{"message":"bad"}', { status: 401 });
      const t = `tok${++tokenN}`;
      valid.clear(); // a new sign-in cancels older tokens, like Genie
      valid.add(t);
      return Response.json({ data: { accessToken: t } });
    }
    const auth = new Headers(init?.headers).get('authorization')?.slice(7) ?? '';
    if (!valid.has(auth)) return new Response('unauthorized', { status: 401 });
    if (new Headers(init?.headers).get('origin') !== 'https://cs002.icxglobal.ai') return new Response('bad origin', { status: 403 });
    if (path === '/chat-sessions/list') {
      const ws = u.searchParams.get('workspace_id');
      const st = u.searchParams.getAll('status[]');
      const limit = Number(u.searchParams.get('limit'));
      const offset = Number(u.searchParams.get('offset'));
      const list = sessions
        .filter((s) => !s.hidden && s.ws === ws && (st.length === 0 || st.includes(s.status)))
        .sort((a, b) => b.last - a.last)
        .slice(offset, offset + limit)
        .map((s) => ({
          id: s.id,
          status: s.status,
          source: 'telegram',
          customer_id: s.customer,
          assignee_id: s.assignee,
          bot: { id: 'b1', name: 'WINBDT' },
          created_at: new Date(s.msgs.length ? (s.msgs[0]!.created_at as string) : s.last).toISOString(),
          last_message: { created_at: new Date(s.last).toISOString() },
        }));
      return Response.json({ data: { data: list } });
    }
    if (path.startsWith('/messages/conversation/customer')) {
      if (!u.searchParams.get('session_id')) {
        // The player's whole history: every chat of that player, newest first.
        const cid = u.searchParams.get('customer_id');
        const all = sessions.filter((x) => x.customer === cid).flatMap((x) => x.msgs);
        all.sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)));
        const off = Number(u.searchParams.get('offset'));
        return Response.json({ data: all.slice(off, off + Number(u.searchParams.get('limit'))) });
      }
      const s = sessions.find((x) => x.id === u.searchParams.get('session_id'))!;
      const offset = Number(u.searchParams.get('offset'));
      const limit = Number(u.searchParams.get('limit'));
      const desc = [...(s.history ?? []), ...s.msgs].sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)));
      return Response.json({ data: desc.slice(offset, offset + limit) });
    }
    if (path.startsWith('/users/')) {
      const id = decodeURIComponent(path.slice(7));
      return Response.json({ data: { id, name: opts.users?.[id] ?? 'Someone' } });
    }
    if (path.startsWith('/chat-sessions/')) {
      const sx = sessions.find((x) => x.id === path.slice(15));
      return Response.json({ data: { id: path.slice(15), ...(sx ? { status: sx.status } : {}), ...(opts.team ? { team_id: opts.team } : {}) } });
    }
    return new Response('not found', { status: 404 });
  };
  return { fetch: fetchFn, log, expireTokens: () => valid.clear() };
}

const msg = (id: string, t: number, extra: Record<string, unknown>) => ({ id, created_at: new Date(t).toISOString(), ...extra });

function chat(id: string, ws = INR, status = 'CLOSED', last = T0 + 600_000, assignee = 'agent-1'): FakeSession {
  return {
    id,
    ws,
    status,
    customer: `cust-${id}`,
    assignee,
    last,
    msgs: [
      msg(`${id}-1`, last - 500_000, { sender_id: `cust-${id}`, customer_id: `cust-${id}`, content: 'mera deposit nahi aaya' }),
      msg(`${id}-2`, last - 400_000, { bot_id: 'b1', content: 'Please wait, connecting you to an agent.' }),
      msg(`${id}-3`, last - 300_000, { notification_data: JSON.stringify({ action: 'assign', target: { id: assignee, name: 'Nagis' } }), content: 'This conversation has been assigned to Nagis.' }),
      msg(`${id}-4`, last - 200_000, { sender_id: assignee, customer_id: `cust-${id}`, content: '<p>Hello sir,&nbsp;please share your <b>UTR</b></p>' }),
      msg(`${id}-5`, last - 100_000, { sender_type: 'customer', type: 'image', content: '' }),
      msg(`${id}-6`, last, { sender: { type: 'agent', name: 'Nagis' }, content: 'Thank you, it is credited now.' }),
    ],
  };
}

async function configure(opts: { enabled?: boolean; sessionsPerRun?: number; workspaces?: unknown[] } = {}) {
  const value = {
    enabled: opts.enabled ?? true,
    workspaces: opts.workspaces ?? [
      { key: 'INR', id: INR, enabled: true },
      { key: 'PKR', id: PKR, enabled: false },
    ],
    statuses: ['CLOSED'],
    backfillHours: 48,
    overlapHours: 12,
    sessionsPerRun: opts.sessionsPerRun ?? 4,
  };
  await env.DB.batch([
    env.DB.prepare(`INSERT OR REPLACE INTO app_settings (key, value_json) VALUES ('icx_reader', ?1)`).bind(JSON.stringify(value)),
    env.DB.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES (?1, ?2)`).bind(STATE_KEYS.credentials, await sealJson(PEPPER, { email: 'qa-reader@example.com', password: 'secret' })),
  ]);
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM icx_state`),
    env.DB.prepare(`DELETE FROM icx_queue`),
    env.DB.prepare(`DELETE FROM icx_workspace_state`),
    env.DB.prepare(`DELETE FROM icx_users`),
    env.DB.prepare(`DELETE FROM icx_errors`),
    env.DB.prepare(`DELETE FROM icx_sync_daily`),
    env.DB.prepare(`DELETE FROM qa_findings`),
    env.DB.prepare(`DELETE FROM chat_sessions WHERE source = 'icx'`),
    env.DB.prepare(`DELETE FROM usage_counters`),
  ]);
});

describe('field extraction (ported from the busy-message script)', () => {
  it('classifies senders with the same fail-safe order', () => {
    const s = { id: 's', customer_id: 'c1' };
    expect(resolveSide(s, { sender: 'agent' }).side).toBe('agent');
    expect(resolveSide(s, { sender_type: 'customer' }).side).toBe('customer');
    expect(resolveSide(s, { role: 'bot' }).side).toBe('nonhuman');
    expect(resolveSide(s, { agent_id: 'a1' }).side).toBe('agent');
    expect(resolveSide(s, { sender_id: 'c1' }).side).toBe('customer');
    expect(resolveSide(s, { bot_id: 'b' }).side).toBe('nonhuman');
    // customer_id alone is metadata ICX also puts on agent messages
    expect(resolveSide(s, { customer_id: 'c1', sender_id: 'x' }).side).toBe('unknown');
    // ... which the QA reader resolves when the sender is a known agent
    expect(senderTypeFor(s, { customer_id: 'c1', sender_id: 'a1' }, new Set(['a1']))).toEqual({ sender: 'agent', unresolved: false, rule: 'assignee-id' });
    expect(senderTypeFor(s, { customer_id: 'c1', sender_id: 'x' }, new Set(['a1']))).toEqual({ sender: 'system', unresolved: true, rule: 'unresolved:customer-metadata-unresolved' });
  });

  it('tells workflow automation, bot, system and agent messages apart', () => {
    const s = { id: 's', customer_id: 'c1' };
    const none = new Set<string>();
    expect(senderTypeFor(s, { sender: 'workflow', content: 'Auto reply' }, none).sender).toBe('workflow');
    expect(senderTypeFor(s, { bot_id: 'b', workflow_id: 'w1', content: 'Hi!' }, none).sender).toBe('workflow');
    expect(senderTypeFor(s, { type: 'automation_message', content: 'x' }, none).sender).toBe('workflow');
    expect(senderTypeFor(s, { bot_id: 'b', content: 'Please wait' }, none).sender).toBe('bot');
    expect(senderTypeFor(s, { bot_id: 'b', type: 'system_notification', content: '' }, none).sender).toBe('system');
    expect(senderTypeFor(s, { sender_id: 'c1', type: 'form_builder_submit' }, none).sender).toBe('customer');
    expect(senderTypeFor(s, { sender: 'agent', content: 'Hello' }, none).sender).toBe('agent');
  });

  it('uses the real ICX shapes: flow blocks are workflow, plain bot is bot, customer button presses stay customer', () => {
    const s = { id: 's', customer: { id: 'c1', metadata: { user_id: 'P1', user_name: 'p' } } };
    const bot = { id: 'b', name: 'Betjili India', workspace_id: 'w' };
    const none = new Set<string>();
    const flowMsg = { id: 'm1', type: 'TEXT', bot_id: 'b', bot, sender_id: null, receiver_id: 'c1', block_id: 'k1', block: { id: 'k1', type: 'NORMAL', setting: { flow_id: 'f1' } }, data: {}, variables: {} };
    expect(senderTypeFor(s, flowMsg, none).sender).toBe('workflow');
    const feedback = { ...flowMsg, type: 'FEEDBACK_FORM', block: { id: 'k2', type: 'FEEDBACK' } };
    expect(senderTypeFor(s, feedback, none).sender).toBe('workflow');
    const plainBot = { id: 'm2', type: 'TEXT', bot_id: 'b', bot, sender_id: null, block_id: null, block: null };
    expect(senderTypeFor(s, plainBot, none).sender).toBe('bot');
    const press = { id: 'm3', type: 'TEXT', bot_id: 'b', bot, sender_id: 'c1', block_id: 'k1', action_id: 'a1', block: null, data: null, variables: {} };
    expect(senderTypeFor(s, press, none).sender).toBe('customer');
    expect(isMenuChoice(press)).toBe(true);
    expect(mayHoldForm(press)).toBe(false);
    const agentMsg = { id: 'm4', type: 'TEXT', bot_id: 'b', bot, sender_id: 'a1', block: null, efficiency: 0 };
    expect(senderTypeFor(s, agentMsg, new Set(['a1'])).sender).toBe('agent');
    const sys = { id: 'm5', type: 'SYSTEM_NOTIFICATION', bot_id: 'b', bot, sender_id: null, notification_data: { type: 'x', action: 'y', trigger_by: { id: 'a1', name: 'A' } } };
    expect(senderTypeFor(s, sys, none).sender).toBe('system');
    expect(mayHoldForm({ sender_id: 'c1', variables: { utr: '123', user_id: 'P1' } })).toBe(true);
    expect(formAnswers({ sender_id: 'c1', variables: { 'UTR number': '123', 'Player ID': 'P1' } })).toBe('UTR number: 123\nPlayer ID: P1');
  });

  it('reads the answers of a submitted form', () => {
    expect(formAnswers({ type: 'form_builder_submit', form_data: { 'User ID': 'A123', 'UTR number': '412398771233', Amount: 2000 } })).toBe(
      'User ID: A123\nUTR number: 412398771233\nAmount: 2000',
    );
    expect(formAnswers({ type: 'form_builder_submit', content: JSON.stringify({ fields: [{ label: 'Phone', value: '98765' }, { label: 'Bank', value: { label: 'SBI' } }] }) })).toBe(
      'Phone: 98765\nBank: SBI',
    );
    expect(formAnswers({ type: 'form_builder_submit', payload: { answers: [{ question: 'Deposit time', answer: '10:30' }] } })).toBe('Deposit time: 10:30');
    expect(formAnswers({ type: 'form_builder_submit', id: 'x' })).toBe('');
    // An upload question: the screenshot is shown as [image] with its link, not as label / value / private lines.
    expect(
      formAnswers({
        sender_id: 'c1',
        data: [
          { label: 'Please input your Crickex Username', value: 'lokesh1992' },
          { label: 'Sir please provide the screenshot of your Withdraw Status.', value: '', private: false, property: '', files: [{ url: 'https://cdn.example.com/u/shot.png', type: 'image/png' }] },
        ],
      }),
    ).toBe('Please input your Crickex Username: lokesh1992\nSir please provide the screenshot of your Withdraw Status.: [image] https://cdn.example.com/u/shot.png');
    expect(formAnswers({ data: [{ label: 'Upload', value: '', private: false }, { label: 'Name', value: 'x' }] })).toBe('Upload: (no answer)\nName: x');
  });

  it('summarises fields for the connection test without message text', () => {
    const f = summarizeFields({ id: 'b35fa25e-7b84-4a0a-879a-d575cddff143', content: 'secret text here', type: 'form_builder_submit', form_data: { phone: '123', utr: '456' }, bot: { id: 'x', name: 'WINBDT' } });
    expect(f).toMatchObject({ id: 'id:b35fa25e', content: 'text(16)', type: 'form_builder_submit', form_data: '{phone,utr}', bot: '{id,name} name=WINBDT' });
    expect(JSON.stringify(f)).not.toContain('secret');
    expect(JSON.stringify(f)).not.toContain('456');
  });

  it('turns HTML message bodies into plain text', () => {
    expect(plainText('<p>Hello sir,&nbsp;please share your <b>UTR</b></p><p>Thanks</p>')).toBe('Hello sir, please share your UTR\nThanks');
  });
});

describe('credentials', () => {
  it('are encrypted at rest and never returned to the browser', async () => {
    const admin = await loginAs('admin');
    const r = await req(admin.cookie, '/api/icx/account', { method: 'PUT', json: { email: 'QA-Reader@example.com', password: 'p@ss-very-secret' } });
    expect(r.status).toBe(200);
    const raw = await env.DB.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(STATE_KEYS.credentials).first<{ value: string }>();
    expect(raw!.value).not.toContain('p@ss-very-secret');
    expect(raw!.value).not.toContain('qa-reader');
    expect(await openJson(PEPPER, raw!.value)).toEqual({ email: 'qa-reader@example.com', password: 'p@ss-very-secret' });
    expect(await openJson('another-pepper-0123456', raw!.value)).toBeNull();
    const cfg = await (await req(admin.cookie, '/api/icx/config')).text();
    expect(cfg).toContain('qa-reader@example.com');
    expect(cfg).not.toContain('p@ss-very-secret');
    const audit = await env.DB.prepare(`SELECT detail_json FROM audit_logs WHERE action = 'icx.account_set' ORDER BY id DESC`).first<{ detail_json: string }>();
    expect(audit!.detail_json).not.toContain('p@ss');
  });

  it('only admins with integrations.manage can change them', async () => {
    const reviewer = await loginAs('qa_reviewer');
    expect((await req(reviewer.cookie, '/api/icx/account', { method: 'PUT', json: { email: 'a@b.co', password: 'x' } })).status).toBe(403);
  });
});

describe('sync', () => {
  it('reads finished chats only, stores them once, with agent, brand, channel and workspace', async () => {
    await configure();
    const icx = fakeIcx([chat('S1'), chat('S2', INR, 'CLOSED', T0 + 900_000), chat('OPEN1', INR, 'OPEN', T0 + 950_000), chat('P1', PKR)]);
    const r = await runSync(env, { fetch: icx.fetch, now: NOW });
    expect(r).toMatchObject({ ran: true, workspace: 'INR', listed: 2, queued: 2, stored: 2, failed: 0, unresolvedSenders: 0, scanComplete: true });
    expect(icx.log.filter((l) => l.includes('sign-in'))).toHaveLength(1);
    expect(icx.log.some((l) => l.includes('OPEN1'))).toBe(false);

    const row = await env.DB.prepare(
      `SELECT s.messages_json, s.workspace, s.brand, s.channel, s.customer_ref, s.agent_message_count, a.name, a.agent_code
         FROM chat_sessions s JOIN agents a ON a.id = s.agent_id WHERE s.source = 'icx' AND s.external_chat_id = 'S1'`,
    ).first<Record<string, string | number>>();
    expect(row).toMatchObject({ workspace: 'INR', brand: 'WINBDT', channel: 'telegram', name: 'Nagis', agent_code: 'agent-1', agent_message_count: 2 });
    expect(String(row!.customer_ref)).toMatch(/^[0-9a-f]{64}$/);
    const msgs = JSON.parse(String(row!.messages_json)) as { sender: string; senderName: string; content: string }[];
    expect(msgs.map((m) => m.sender)).toEqual(['customer', 'bot', 'system', 'agent', 'customer', 'agent']);
    expect(msgs[1]!.senderName).toBe('WINBDT');
    expect(msgs[3]).toMatchObject({ senderName: 'Nagis', content: 'Hello sir, please share your UTR' });
    expect(msgs[4]!.content).toBe('[image]');
    expect(String(row!.messages_json)).not.toContain('cust-S1');

    // Second run: nothing new, no new sign-in (token reused).
    const icxLogBefore = icx.log.length;
    const r2 = await runSync(env, { fetch: icx.fetch, now: NOW + 60_000 });
    expect(r2).toMatchObject({ queued: 0, stored: 0 });
    expect(icx.log.slice(icxLogBefore).filter((l) => l.includes('sign-in'))).toHaveLength(0);
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM chat_sessions WHERE source = 'icx'`).first<{ n: number }>();
    expect(n!.n).toBe(2);
  });

  it('signs in again once when the token was cancelled (HTTP 401)', async () => {
    await configure();
    const icx = fakeIcx([chat('S1')]);
    await runSync(env, { fetch: icx.fetch, now: NOW });
    icx.expireTokens();
    await env.DB.prepare(`UPDATE icx_workspace_state SET high_water_ms = NULL, scan_offset = 0`).run();
    await env.DB.prepare(`UPDATE icx_queue SET status = 'pending'`).run();
    await env.DB.prepare(`DELETE FROM chat_sessions WHERE source = 'icx'`).run();
    const before = icx.log.length;
    const r = await runSync(env, { fetch: icx.fetch, now: NOW + 120_000 });
    expect(r.stored).toBe(1);
    expect(icx.log.slice(before).filter((l) => l.includes('sign-in'))).toHaveLength(1);
  });

  it('pauses automatic sign-in after a failed one (protects the Genie account)', async () => {
    await configure();
    const icx = fakeIcx([chat('S1')], { password: 'changed' });
    const r = await runSync(env, { fetch: icx.fetch, now: NOW });
    expect(r.errors.join()).toMatch(/sign-in failed/);
    const r2 = await runSync(env, { fetch: icx.fetch, now: NOW + 60_000 });
    expect(r2.errors.join()).toMatch(/sign-in paused/);
    expect(icx.log.filter((l) => l.includes('sign-in'))).toHaveLength(1);
    const err = await env.DB.prepare(`SELECT kind FROM icx_errors ORDER BY id LIMIT 1`).first<{ kind: string }>();
    expect(err!.kind).toBe('login');
  });

  it('walks a long list over several runs within the request budget', async () => {
    await configure({ sessionsPerRun: 10 });
    const many = Array.from({ length: 230 }, (_, i) => chat(`M${String(i).padStart(3, '0')}`, INR, 'CLOSED', T0 + i * 60_000));
    const icx = fakeIcx(many);
    let t = NOW;
    let runs = 0;
    let maxRequests = 0;
    for (; runs < 60; runs++) {
      const r = await runSync(env, { fetch: icx.fetch, now: (t += 60_000) });
      maxRequests = Math.max(maxRequests, r.icxRequests);
      const left = await env.DB.prepare(`SELECT COUNT(*) AS n FROM icx_queue WHERE status = 'pending'`).first<{ n: number }>();
      const stored = await env.DB.prepare(`SELECT COUNT(*) AS n FROM chat_sessions WHERE source = 'icx'`).first<{ n: number }>();
      if (stored!.n === 230 && left!.n === 0) break;
    }
    const stored = await env.DB.prepare(`SELECT COUNT(*) AS n FROM chat_sessions WHERE source = 'icx'`).first<{ n: number }>();
    expect(stored!.n).toBe(230);
    expect(maxRequests).toBeLessThanOrEqual(45) // one more per chat: the player's whole history (earlier chats);
    const day = await env.DB.prepare(`SELECT SUM(stored) AS s FROM icx_sync_daily`).first<{ s: number }>();
    expect(day!.s).toBe(230);
  });

  it('does nothing when disabled, unless run manually; never two runs at once', async () => {
    await configure({ enabled: false });
    const icx = fakeIcx([chat('S1')]);
    expect(await runSync(env, { fetch: icx.fetch, now: NOW })).toMatchObject({ ran: false, reason: 'disabled' });
    expect(icx.log).toHaveLength(0);
    await env.DB.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES (?1, ?2)`).bind(STATE_KEYS.lock, String(NOW + 30_000)).run();
    expect(await runSync(env, { fetch: icx.fetch, now: NOW, manual: true })).toMatchObject({ ran: false, reason: 'locked' });
    expect((await runSync(env, { fetch: icx.fetch, now: NOW + 31_000, manual: true })).stored).toBe(1);
  });

  it('stops at the per-run request budget and finishes next run', async () => {
    await configure();
    const icx = fakeIcx([chat('S1')]);
    const client = new IcxClient(env.DB, PEPPER, { fetch: icx.fetch, maxRequests: 1 });
    await client.login();
    await expect(client.listSessions(INR, 0, ['CLOSED'])).rejects.toMatchObject({ kind: 'budget' });
  });
});

describe('trigger endpoint', () => {
  it('requires the trigger key', async () => {
    const run = (key: string) => app.request('/api/icx/run', { method: 'POST', headers: { authorization: `Bearer ${key}` } }, env);
    expect((await run('nope')).status).toBe(401);
    const admin = await loginAs('admin');
    const k = (await (await req(admin.cookie, '/api/icx/trigger-key', { method: 'POST' })).json()) as { key: string };
    expect(k.key).toMatch(/^icxrun_/);
    const r = await run(k.key);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ran: false }); // no account configured in this test
    const cfg = (await (await req(admin.cookie, '/api/icx/config')).json()) as { triggerConfigured: boolean; lastTriggerAt: string | null };
    expect(cfg.triggerConfigured).toBe(true);
    expect(cfg.lastTriggerAt).not.toBeNull();
  });
});

describe('connection test', () => {
  it('reports status values, fields, sender rules and a preview', async () => {
    await configure();
    const { probeConnection } = await import('../src/icx/probe');
    const icx = fakeIcx([chat('S1'), chat('OPEN1', INR, 'OPEN', T0 + 950_000)]);
    const r = await probeConnection(env, { fetch: icx.fetch });
    expect(r.login.ok).toBe(true);
    expect(r.workspaces).toHaveLength(1);
    const w = r.workspaces[0]!;
    expect(w).toMatchObject({ key: 'INR', ok: true, statusCounts: { CLOSED: 1, OPEN: 1 }, matching: 1 });
    expect(w.sessionFields).toContain('assignee_id');
    expect(w.sample).toMatchObject({ sessionId: 'S1', agent: 'Nagis', brand: 'WINBDT', channel: 'telegram', messageCount: 6, unresolvedSenders: 0 });
    expect(w.sample!.preview.map((p) => p.rule)).toContain('customer-actor-id');
    expect(r.icxRequests).toBeLessThanOrEqual(24);
    // read-only: nothing stored
    expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM chat_sessions WHERE source = 'icx'`).first<{ n: number }>()).toEqual({ n: 0 });
  });
});

describe('reading: GMT+8 days, newer versions, read again, past period', () => {
  it('dates a chat by the day it ended in GMT+8', async () => {
    await configure();
    const late = Date.parse('2026-12-05T17:30:00Z'); // 01:30 on 6 Dec in Taipei
    const icx = fakeIcx([chat('D1', INR, 'CLOSED', late)]);
    await runSync(env, { fetch: icx.fetch, now: NOW });
    const row = await env.DB.prepare(`SELECT conversation_date FROM chat_sessions WHERE external_chat_id = 'D1'`).first();
    expect(row).toEqual({ conversation_date: '2026-12-06' });
  });

  it('replaces a stored chat when ICX has a newer version, and checks it again', async () => {
    await configure();
    const s1 = chat('V1');
    const icx = fakeIcx([s1]);
    await runSync(env, { fetch: icx.fetch, now: NOW });
    await env.DB.prepare(`UPDATE chat_sessions SET qa_status = 'pass', qa_score = 100 WHERE external_chat_id = 'V1'`).run();
    // Two more messages arrive in ICX after the chat was stored.
    s1.msgs.push(msg('V1-7', s1.last + 60_000, { sender_id: 'cust-V1', customer_id: 'cust-V1', content: 'one more thing' }));
    s1.msgs.push(msg('V1-8', s1.last + 120_000, { sender: { type: 'agent', name: 'Nagis' }, content: 'Sure sir' }));
    s1.last += 120_000;
    await env.DB.prepare(`UPDATE icx_workspace_state SET high_water_ms = NULL, scan_offset = 0`).run();
    const r = await runSync(env, { fetch: icx.fetch, now: NOW + 3_600_000 });
    expect(r.replaced).toBe(1);
    const row = await env.DB.prepare(`SELECT message_count, content_version, qa_status FROM chat_sessions WHERE external_chat_id = 'V1'`).first();
    expect(row).toEqual({ message_count: 8, content_version: 2, qa_status: 'pending' });
    // Content still cannot be changed any other way.
    await expect(env.DB.prepare(`UPDATE chat_sessions SET messages_json = '[]' WHERE external_chat_id = 'V1'`).run()).rejects.toThrow(/immutable/);
  });

  it('reads stored chats again and fills in a missing team, without storing them twice', async () => {
    await configure();
    await runSync(env, { fetch: fakeIcx([chat('R1')]).fetch, now: NOW });
    expect(await env.DB.prepare(`SELECT icx_team_id FROM chat_sessions WHERE external_chat_id = 'R1'`).first()).toEqual({ icx_team_id: null });
    expect(await queueReread(env.DB, 10)).toBe(1);
    const r = await runSync(env, { fetch: fakeIcx([chat('R1')], { team: 'team-cx' }).fetch, now: NOW + 60_000, manual: true });
    expect(r).toMatchObject({ duplicates: 1, stored: 0 });
    expect(await env.DB.prepare(`SELECT icx_team_id FROM chat_sessions WHERE external_chat_id = 'R1'`).first()).toEqual({ icx_team_id: 'team-cx' });
    const n = await env.DB.prepare(`SELECT COUNT(*) AS n FROM chat_sessions WHERE external_chat_id = 'R1'`).first();
    expect(n).toEqual({ n: 1 });
  });

  it('reads a past period: only chats that ended inside it', async () => {
    await configure();
    const day = Date.parse('2026-12-04T00:00:00Z');
    const icx = fakeIcx([chat('P-in', INR, 'CLOSED', day + 3_600_000), chat('P-after', INR, 'CLOSED', day + 30 * 3_600_000), chat('P-before', INR, 'CLOSED', day - 3_600_000)]);
    await env.DB.batch([saveBackfillStatement(env.DB, { workspaces: [{ id: INR, key: 'INR', offset: 0 }], fromMs: day, toMs: day + 86_400_000 - 1, queued: 0, startedAt: '' })]);
    const r = await runSync(env, { fetch: icx.fetch, now: NOW, manual: true });
    // The past period adds P-in; new-chat discovery keeps running in the same run (P-after is recent).
    const ids = (await env.DB.prepare(`SELECT external_chat_id AS id FROM chat_sessions WHERE source = 'icx'`).all<{ id: string }>()).results.map((x) => x.id);
    expect(ids).toContain('P-in');
    expect(ids).not.toContain('P-before');
    expect(r.queued).toBeGreaterThanOrEqual(1);
    expect(await env.DB.prepare(`SELECT 1 FROM icx_state WHERE key = 'backfill_job'`).first()).toBeNull();
  });
});

describe('media links', () => {
  it('keeps the link of a voice message, picture or file, never an avatar', () => {
    expect(mediaOf({ type: 'audio', attachments: [{ url: 'https://cdn.test/v/123.ogg' }], sender: { avatar: 'https://cdn.test/a.png' } })).toEqual({ label: '[voice]', url: 'https://cdn.test/v/123.ogg' });
    expect(mediaOf({ type: 'image', content: JSON.stringify({ url: 'https://cdn.test/p/1.jpg' }) })).toEqual({ label: '[image]', url: 'https://cdn.test/p/1.jpg' });
    expect(mediaOf({ type: 'file', file_url: 'https://cdn.test/f/statement.pdf' })).toEqual({ label: '[file]', url: 'https://cdn.test/f/statement.pdf' });
    expect(mediaOf({ type: 'text', content: 'hello', sender: { avatar: 'https://cdn.test/a.png' } })).toBeNull();
  });
});

describe('player name from the ICX chat', () => {
  it('reads customer.metadata, then the customer name; ignores placeholders', async () => {
    const { customerNameOf } = await import('../src/icx/extract');
    expect(customerNameOf({ customer: { id: 'c1', metadata: { user_id: 'qateam020', user_name: 'qatest' }, name: 'x' } })).toBe('qateam020');
    expect(customerNameOf({ customer: { id: 'c1', metadata: { user_name: 'rahul_77' }, name: '7330934687' } })).toBe('rahul_77');
    expect(customerNameOf({ customer: { id: 'c1', name: '7330934687' } })).toBe('7330934687');
    expect(customerNameOf({ customer: { id: 'c1', name: 'Guest 123' } })).toBe('');
    expect(customerNameOf({})).toBe('');
  });
});

describe('DI User ID from the DI ID', () => {
  it('takes the part after the site number', async () => {
    const { customerNameOf } = await import('../src/icx/extract');
    expect(customerNameOf({ customer: { id: 'c1', name: 'Kaajasuresh', metadata: { user_name: 'Kaajasuresh', di_id: '56_7330934687' } } })).toBe('7330934687');
    expect(customerNameOf({ customer: { id: 'c1', name: 'Kaajasuresh', metadata: { foo: '56_qateam020' } } })).toBe('qateam020');
  });
});

describe('numeric DI User ID', () => {
  it('is taken as it is', async () => {
    const { customerNameOf } = await import('../src/icx/extract');
    expect(customerNameOf({ customer: { id: 'c1', name: '', metadata: { user_id: '7330934687', user_name: 'Kaaja' } } })).toBe('7330934687');
    expect(customerNameOf({ customer: { id: 'c1', metadata: { user_id: 7330934687 } } })).toBe('7330934687');
  });

  it('does not stop the past-period search at one older chat out of order', async () => {
    await configure();
    const day = Date.parse('2026-12-04T00:00:00Z');
    const page1 = Array.from({ length: 99 }, (_, i) => chat(`N${i}`, INR, 'CLOSED', day + 40 * 3_600_000 + i * 1000));
    // A chat that ended long ago shows up among the newest (it was touched again).
    page1.splice(10, 0, chat('OLD', INR, 'CLOSED', day - 10 * 86_400_000));
    const icx = fakeIcx([...page1, chat('P2-in', INR, 'CLOSED', day + 3_600_000)]);
    await env.DB.batch([saveBackfillStatement(env.DB, { workspaces: [{ id: INR, key: 'INR', offset: 0 }], fromMs: day, toMs: day + 86_400_000 - 1, queued: 0, startedAt: '' })]);
    for (let i = 0; i < 4; i++) await runSync(env, { fetch: icx.fetch, now: NOW + i * 60_000, manual: true });
    const q = await env.DB.prepare(`SELECT 1 FROM icx_queue WHERE session_id = 'P2-in'`).first();
    expect(q).not.toBeNull();
  });

  it("reads a player's earlier chat that ICX does not list (only the latest chat per player is listed)", async () => {
    await configure();
    const early = chat('E1', INR, 'CLOSED', T0 + 100_000);
    const late = chat('L1', INR, 'CLOSED', T0 + 3_000_000);
    early.customer = late.customer = 'cust-same';
    early.hidden = true;
    const tag = (s: FakeSession) => s.msgs.map((m) => ({ ...m, session_id: s.id, customer_id: 'cust-same', ...(String(m.sender_id ?? '').startsWith('cust-') ? { sender_id: 'cust-same' } : {}) }));
    early.msgs = tag(early);
    late.msgs = tag(late);
    const icx = fakeIcx([early, late]);
    for (let i = 0; i < 3; i++) await runSync(env, { fetch: icx.fetch, now: NOW + i * 60_000, manual: true });
    const ids = (await env.DB.prepare(`SELECT external_chat_id AS id FROM chat_sessions WHERE external_chat_id IN ('E1', 'L1')`).all<{ id: string }>()).results.map((x) => x.id).sort();
    expect(ids).toEqual(['E1', 'L1']);
  });

  it("never stores a player's other chat while it is still open; reads it once it is finished", async () => {
    await configure();
    const early = chat('E2', INR, 'OPEN', T0 + 100_000);
    const late = chat('L2', INR, 'CLOSED', T0 + 3_000_000);
    early.customer = late.customer = 'cust-same2';
    early.hidden = true;
    const tag = (x: FakeSession) => x.msgs.map((m) => ({ ...m, session_id: x.id, customer_id: 'cust-same2', ...(String(m.sender_id ?? '').startsWith('cust-') ? { sender_id: 'cust-same2' } : {}) }));
    const full = tag(early);
    early.msgs = full.slice(0, 4); // the agent's first message; the chat is still going on
    late.msgs = tag(late);
    const icx = fakeIcx([early, late]);
    for (let i = 0; i < 3; i++) await runSync(env, { fetch: icx.fetch, now: NOW + i * 60_000, manual: true });
    expect(await env.DB.prepare(`SELECT 1 FROM chat_sessions WHERE external_chat_id = 'E2'`).first()).toBeNull();
    expect(await env.DB.prepare(`SELECT status, last_error FROM icx_queue WHERE session_id = 'E2'`).first()).toMatchObject({ status: 'pending', last_error: expect.stringContaining('still open') });

    // The chat finishes: read whole, 20 minutes later.
    early.status = 'CLOSED';
    early.msgs = full;
    for (let i = 0; i < 3; i++) await runSync(env, { fetch: icx.fetch, now: NOW + 20 * 60_000 + i * 60_000, manual: true });
    const row = await env.DB.prepare(`SELECT messages_json FROM chat_sessions WHERE external_chat_id = 'E2'`).first<{ messages_json: string }>();
    expect(JSON.parse(row!.messages_json)).toHaveLength(full.length);
  });

  it('reads again a stored chat that ends before what the player history shows (stored half-way)', async () => {
    await configure();
    const early = chat('E3', INR, 'CLOSED', T0 + 100_000);
    const late = chat('L3', INR, 'CLOSED', T0 + 3_000_000);
    early.customer = late.customer = 'cust-same3';
    early.hidden = true;
    const tag = (x: FakeSession) => x.msgs.map((m) => ({ ...m, session_id: x.id, customer_id: 'cust-same3', ...(String(m.sender_id ?? '').startsWith('cust-') ? { sender_id: 'cust-same3' } : {}) }));
    const full = tag(early);
    early.msgs = full.slice(0, 4); // stored this way by the old reader
    late.msgs = tag(late);
    const icx = fakeIcx([early, late]);
    for (let i = 0; i < 3; i++) await runSync(env, { fetch: icx.fetch, now: NOW + i * 60_000, manual: true });
    const before = await env.DB.prepare(`SELECT messages_json FROM chat_sessions WHERE external_chat_id = 'E3'`).first<{ messages_json: string }>();
    expect(JSON.parse(before!.messages_json)).toHaveLength(4);

    // ICX has the rest; the player's next chat shows it, so the stored copy is read again and replaced.
    early.msgs = full;
    const next = chat('N3', INR, 'CLOSED', T0 + 6_000_000);
    next.customer = 'cust-same3';
    next.msgs = tag(next);
    late.hidden = true;
    const icx2 = fakeIcx([early, late, next]);
    for (let i = 0; i < 4; i++) await runSync(env, { fetch: icx2.fetch, now: NOW + 30 * 60_000 + i * 60_000, manual: true });
    const after = await env.DB.prepare(`SELECT messages_json FROM chat_sessions WHERE external_chat_id = 'E3'`).first<{ messages_json: string }>();
    expect(JSON.parse(after!.messages_json)).toHaveLength(full.length);
  });

  it('reads each stored chat once more two hours later; a newer version replaces it', async () => {
    await configure();
    const c = chat('S1', INR, 'CLOSED', T0 + 100_000);
    c.customer = 'cust-s1';
    const full = c.msgs.map((m) => ({ ...m, customer_id: 'cust-s1', ...(String(m.sender_id ?? '').startsWith('cust-') ? { sender_id: 'cust-s1' } : {}) }));
    c.msgs = full.slice(0, 4); // ICX adds the rest after the chat was read
    const icx = fakeIcx([c]);
    for (let i = 0; i < 2; i++) await runSync(env, { fetch: icx.fetch, now: NOW + i * 60_000, manual: true });
    const stored = await env.DB.prepare(`SELECT created_at FROM chat_sessions WHERE external_chat_id = 'S1'`).first<{ created_at: string }>();
    expect(stored).not.toBeNull();
    c.msgs = full;
    c.last = T0 + 900_000;

    const at = Date.parse(stored!.created_at);
    await env.DB.prepare(`INSERT OR REPLACE INTO icx_state (key, value) VALUES ('settle_cursor', ?1)`).bind(new Date(at - 1000).toISOString()).run();
    expect(await queueSettleRereads(env.DB, at + 30 * 60_000)).toBe(0); // too soon
    await env.DB.prepare(`DELETE FROM icx_state WHERE key = 'settle_last_run'`).run();
    expect(await queueSettleRereads(env.DB, at + 2 * 3_600_000 + 60_000)).toBe(1);
    await env.DB.prepare(`DELETE FROM icx_state WHERE key = 'settle_last_run'`).run();
    expect(await queueSettleRereads(env.DB, at + 2 * 3_600_000 + 20 * 60_000)).toBe(0); // read once only

    for (let i = 0; i < 3; i++) await runSync(env, { fetch: icx.fetch, now: NOW + 3 * 3_600_000 + i * 60_000, manual: true });
    const after = await env.DB.prepare(`SELECT messages_json FROM chat_sessions WHERE external_chat_id = 'S1'`).first<{ messages_json: string }>();
    expect(JSON.parse(after!.messages_json)).toHaveLength(full.length);
  });
});
