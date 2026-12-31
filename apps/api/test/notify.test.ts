import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { sealJson } from '../src/icx/secrets';
import { enqueueStmt, mapHeader, processNotifications } from '../src/notify/sync';
import { insertSessionStatement, seedTeamAndAgent } from './fixtures';
import { loginAs, req } from './auth-helpers';

const SHEET = 'S'.repeat(30);
type Call = { url: string; method: string; body: unknown };

/** Telegram + Google answered in memory; the Sheet "Dec" has a header and two filled rows. */
function fakeServices() {
  const calls: Call[] = [];
  const notes: (string | null)[] = [null, null, null];
  const fetch = async (url: string, init?: RequestInit) => {
    const body = init?.body ? (typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body) : undefined;
    calls.push({ url, method: init?.method ?? 'GET', body });
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('https://api.telegram.org/')) return json({ ok: true, result: { message_id: 77 } });
    if (url.startsWith('https://oauth2.googleapis.com/token')) return json({ access_token: 'tok', expires_in: 3600 });
    if (url.includes(':batchUpdate')) {
      const reqs = (body as { requests: Record<string, { range?: { startRowIndex: number } }>[] }).requests;
      for (const r of reqs) {
        if (r.updateCells) notes[r.updateCells.range!.startRowIndex] = 'QA:' + 'x';
      }
      return json({});
    }
    if (url.includes('fields=sheets.data.rowData.values.note')) return json({ sheets: [{ data: [{ rowData: notes.map((n) => ({ values: [n ? { note: n } : {}] })) }] }] });
    if (url.includes('fields=properties.title')) return json({ properties: { title: 'INR Mistake report 2026' }, sheets: [{ properties: { sheetId: 5, title: 'Dec' } }] });
    if (url.includes('/values/') && (init?.method ?? 'GET') === 'GET') {
      const one = decodeURIComponent(url).match(/!A(\d+):[A-Z]+(\d+)/);
      if (one && one[1] === one[2] && Number(one[1]) > 3) return json({ values: [] }); // a single empty row
      if (decodeURIComponent(url).includes('A1:Z1'))
        return json({ values: [['Date', 'CS Name', 'Subject ', 'Chat ID', 'Screenshot', 'Detailed Remark', 'Brand Name', 'PIC', '', 'Mistake ']] });
      return json({ values: [['Date'], ['1-Dec', 'Someone'], ['2-Dec', 'Other']] });
    }
    return json({});
  };
  return { calls, fetch, notes };
}

async function rsaKeyPem(): Promise<string> {
  const k = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey('pkcs8', k.privateKey)) as ArrayBuffer);
  return `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----\n`;
}

let findingId = '';
let reviewer = '';

beforeAll(async () => {
  await seedTeamAndAgent('nt');
  await env.DB.batch([
    env.DB.prepare(`UPDATE teams SET workspace = 'INR' WHERE id = 'team-nt'`),
    env.DB.prepare(`UPDATE agents SET real_name = 'Real Person', agent_type = 'internal' WHERE id = 'agent-nt'`),
    await insertSessionStatement({ id: 'nt-1', externalId: 'NT-1', agentId: 'agent-nt' }),
  ]);
  await env.DB.batch([
    env.DB.prepare(`UPDATE chat_sessions SET workspace = 'INR', brand = 'Crickex', team_id = 'team-nt' WHERE id = 'nt-1'`),
    env.DB.prepare(
      `INSERT INTO qa_findings (id, session_id, message_seq, rule_code, category, severity, finding_type, confidence, reason, rule_set_version)
       VALUES ('nf-1', 'nt-1', 4, 'SOP-F1-008', 'poor_customer_handling', 'minor', 'confirmed', 1, 'Reply took 4 min; the limit is 3 min.', 1)`,
    ),
    env.DB.prepare(
      `INSERT OR IGNORE INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_defined, category, default_severity, status) VALUES ('r-nt', 'SOP-F1-008', NULL, 'r-nt', 'Later replies within 3 minutes', 0, 'other', 'minor', 'candidate')`,
    ),
    env.DB.prepare(`UPDATE notify_targets SET tg_chat_id = '-1001234567', sheet_id = ?1, sheet_enabled = 1, tags = '@lead1 @lead2' WHERE id = 'INR:internal'`).bind(SHEET),
    env.DB.prepare(`INSERT INTO notify_topics (target_id, brand, thread_id) VALUES ('INR:internal', 'crickex', '42')`),
    env.DB.prepare(`INSERT INTO notify_sheets (target_id, year, sheet_id) VALUES ('INR:internal', 2026, ?1)`).bind(SHEET),
    env.DB.prepare(`INSERT INTO notify_settings (key, value) VALUES ('enabled', '1')`),
    env.DB.prepare(`INSERT INTO notify_settings (key, value) VALUES ('tg_token', ?1)`).bind(await sealJson(env.PASSWORD_PEPPER, { token: '123456:ABC' })),
    env.DB.prepare(`INSERT INTO notify_settings (key, value) VALUES ('google_key', ?1)`).bind(
      await sealJson(env.PASSWORD_PEPPER, { client_email: 'qa@x.iam.gserviceaccount.com', private_key: await rsaKeyPem() }),
    ),
  ]);
  findingId = 'nf-1';
  reviewer = (await loginAs('qa_manager')).id;
});

const review = (id: string, decision: string, at: string, comment: string | null = null) =>
  env.DB.prepare(`INSERT INTO qa_reviews (id, finding_id, session_id, reviewer_id, decision, comment, created_at) VALUES (?1, ?2, 'nt-1', ?3, ?4, ?5, ?6)`).bind(
    id,
    findingId,
    reviewer,
    decision,
    comment,
    at,
  );

describe('mistake notifications', () => {
  it('maps the Sheet header (INR: Chat ID + Screenshot; PKR: one column) and stops before the totals', () => {
    expect(mapHeader(['Date', 'CS Name', 'Subject ', 'Chat ID', 'Screenshot', 'Detailed Remark', 'Brand Name', 'PIC', '', 'Mistake '])).toEqual({
      cols: ['date', 'name', 'subject', 'chat', 'screenshot', 'remark', 'brand', 'pic'],
      last: 7,
    });
    expect(mapHeader(['Date', 'CS Name', 'Subject ', 'Chat ID & Mistake screenshot ', 'Detailed Remark', 'Brand Name', 'PIC']).cols).toEqual([
      'date',
      'name',
      'subject',
      'chatShot',
      'remark',
      'brand',
      'pic',
    ]);
    // INR December: "Chat ID" and "Chat ID & Mistake screenshot" → the second is the screenshot.
    expect(mapHeader(['Date', 'CS Name', 'Subject ', 'Chat ID', 'Chat ID & Mistake screenshot ']).cols[4]).toBe('screenshot');
  });

  it('confirm → Telegram topic + Sheet row; reject → WITHDRAWN + row removed', async () => {
    const svc = fakeServices();
    await env.DB.batch([
      review('nr-1', 'confirmed', '2026-12-17T01:00:00.000Z'),
      env.DB.prepare(`INSERT INTO finding_screenshots (finding_id, url) VALUES ('nf-1', 'https://prnt.sc/abc')`),
      enqueueStmt(env.DB, findingId, 'nt-1'),
    ]);
    expect(await processNotifications(env, { fetch: svc.fetch })).toEqual({ done: 1, failed: 0 });
    const send = svc.calls.find((c) => c.url.endsWith('/sendMessage'))!;
    expect(send.body).toMatchObject({ chat_id: '-1001234567', message_thread_id: 42, parse_mode: 'HTML' });
    const text = (send.body as { text: string }).text;
    expect(text).toContain('Real Person');
    expect(text).toContain('Late Reply');
    expect(text).toContain('https://prnt.sc/abc');
    expect(text).toContain('@lead1 @lead2');
    expect(text).toContain('01-12-2026');
    const put = svc.calls.find((c) => c.method === 'PUT')!;
    expect(decodeURIComponent(put.url)).toContain("'Dec'!A4:H4");
    const row = (put.body as { values: string[][] }).values[0]!;
    expect(row[0]).toBe('2026-12-01');
    expect(row.slice(1, 3)).toEqual(['Real Person', 'Late Reply']);
    expect(row[4]).toBe('https://prnt.sc/abc');
    expect(row[6]).toBe('Crickex');
    const post = await env.DB.prepare(`SELECT state, tg_message_id, sheet_row, next_at FROM finding_posts WHERE finding_id = 'nf-1'`).first();
    expect(post).toMatchObject({ state: 'posted', tg_message_id: '77', sheet_row: 4, next_at: 0 });

    // Rejected afterwards: the message is edited (not sent again) and the row's cells move up (A:H only).
    const svc2 = fakeServices();
    svc2.notes[3] = `QA:${findingId}`;
    await env.DB.batch([review('nr-2', 'rejected', '2026-12-17T02:00:00.000Z', 'Agent asked in Urdu'), enqueueStmt(env.DB, findingId, 'nt-1', true)]);
    await processNotifications(env, { fetch: svc2.fetch });
    // Not sent again; one short note says it was withdrawn in the QA system.
    const notes = svc2.calls.filter((c) => c.url.endsWith('/sendMessage')).map((c) => (c.body as { text: string }).text);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/Withdrawn in the QA system by .* · \d\d:\d\d \(Sri Lanka time\)\nReason: "Agent asked in Urdu"/);
    const edit = svc2.calls.find((c) => c.url.endsWith('/editMessageText'))!;
    expect((edit.body as { text: string }).text).toMatch(/WITHDRAWN.*Agent asked in Urdu/s);
    const del = svc2.calls.find((c) => c.url.includes(':batchUpdate'))!;
    expect((del.body as { requests: { deleteRange: unknown }[] }).requests[0]!.deleteRange).toEqual({
      range: { sheetId: 5, startRowIndex: 3, endRowIndex: 4, startColumnIndex: 0, endColumnIndex: 8 },
      shiftDimension: 'ROWS',
    });
    expect(await env.DB.prepare(`SELECT state FROM finding_posts WHERE finding_id = 'nf-1'`).first()).toMatchObject({ state: 'withdrawn' });
  });

  it('switching the Sheet on writes the mistakes the group already got without a Sheet row', async () => {
    const admin = await loginAs('super_admin');
    await env.DB.batch([
      env.DB.prepare(`UPDATE notify_targets SET sheet_enabled = 0 WHERE id = 'INR:internal'`),
      env.DB.prepare(`INSERT INTO finding_posts (finding_id, session_id, target_id, state, next_at, attempts, updated_at) VALUES ('bf-1', 'nt-x', 'INR:internal', 'posted', 0, 0, ?1)`).bind(new Date().toISOString()),
      env.DB.prepare(`INSERT INTO finding_posts (finding_id, session_id, target_id, state, sheet_row, next_at, attempts, updated_at) VALUES ('bf-2', 'nt-x', 'INR:internal', 'posted', 7, 0, 0, ?1)`).bind(new Date().toISOString()),
    ]);
    const r = await req(admin.cookie, '/api/notify/targets/INR:internal', { method: 'PUT', json: { sheetEnabled: true } });
    expect(await r.json()).toMatchObject({ backfill: 1 });
    const rows = (await env.DB.prepare(`SELECT finding_id, next_at FROM finding_posts WHERE finding_id IN ('bf-1','bf-2') ORDER BY finding_id`).all<{ finding_id: string; next_at: number }>()).results;
    expect(rows[0]!.next_at).toBeGreaterThan(0);
    expect(rows[1]!.next_at).toBe(0);
    await env.DB.prepare(`DELETE FROM finding_posts WHERE finding_id IN ('bf-1','bf-2')`).run();
  });

  it('settings page needs integrations.manage; an agent without a type is not sent', async () => {
    const admin = await loginAs('super_admin');
    const r = await req(admin.cookie, '/api/notify');
    expect(r.status).toBe(200);
    const d = (await r.json()) as { telegram: { set: boolean }; targets: { id: string }[] };
    expect(d.telegram.set).toBe(true);
    expect(d.targets.map((t) => t.id)).toEqual(['INR:internal', 'INR:outsource', 'PKR:internal', 'PKR:outsource']);
    const viewer = await loginAs('viewer');
    expect((await req(viewer.cookie, '/api/notify')).status).toBe(403);

    await env.DB.batch([
      env.DB.prepare(`UPDATE agents SET agent_type = NULL WHERE id = 'agent-nt'`),
      review('nr-3', 'confirmed', '2026-12-17T03:00:00.000Z'),
      enqueueStmt(env.DB, findingId, 'nt-1'),
    ]);
    const svc = fakeServices();
    await processNotifications(env, { fetch: svc.fetch });
    expect(svc.calls).toHaveLength(0);
    expect(await env.DB.prepare(`SELECT state, note FROM finding_posts WHERE finding_id = 'nf-1'`).first<{ note: string }>()).toMatchObject({ state: 'skipped' });
  });

  it('Telegram buttons: Confirm records who and removes the buttons; Withdraw asks why, then withdraws', async () => {
    const { handleUpdate } = await import('../src/notify/webhook');
    const secret = 'a'.repeat(48);
    await env.DB.batch([
      env.DB.prepare(`UPDATE agents SET agent_type = 'internal' WHERE id = 'agent-nt'`),
      env.DB.prepare(`INSERT OR REPLACE INTO notify_settings (key, value) VALUES ('tg_connected', '1')`),
      env.DB.prepare(`INSERT OR REPLACE INTO notify_settings (key, value) VALUES ('tg_secret', ?1)`).bind(await sealJson(env.PASSWORD_PEPPER, { secret })),
      env.DB.prepare(
        `INSERT INTO qa_findings (id, session_id, message_seq, rule_code, category, severity, finding_type, confidence, reason, rule_set_version)
         VALUES ('nf-2', 'nt-1', 5, 'SOP-F1-008', 'poor_customer_handling', 'minor', 'confirmed', 1, 'Slow reply.', 1),
                ('nf-3', 'nt-1', 6, 'SOP-F1-008', 'poor_customer_handling', 'minor', 'confirmed', 1, 'Slow reply again.', 1)`,
      ),
    ]);
    const confirm = (id: string, rid: string) =>
      env.DB.batch([
        env.DB.prepare(`INSERT INTO qa_reviews (id, finding_id, session_id, reviewer_id, decision, created_at) VALUES (?1, ?2, 'nt-1', ?3, 'confirmed', '2026-12-18T01:00:00.000Z')`).bind(rid, id, reviewer),
        enqueueStmt(env.DB, id, 'nt-1'),
      ]);
    await confirm('nf-2', 'nr-10');
    await confirm('nf-3', 'nr-11');
    const svc = fakeServices();
    await processNotifications(env, { fetch: svc.fetch });
    const sent = svc.calls.filter((c) => c.url.endsWith('/sendMessage')).map((c) => c.body as { reply_markup?: { inline_keyboard: { callback_data: string }[][] } });
    expect(sent.map((b) => b.reply_markup?.inline_keyboard[0]!.map((k) => k.callback_data))).toEqual([['c:nf-2', 'w:nf-2'], ['c:nf-3', 'w:nf-3']]);
    expect(await env.DB.prepare(`SELECT tg_state FROM finding_posts WHERE finding_id = 'nf-2'`).first()).toMatchObject({ tg_state: 'waiting' });

    // Wrong secret: refused.
    const { app } = await import('../src/app');
    const refused = await app.request('/api/tg/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'nope' }, body: '{}' }, env);
    expect(refused.status).toBe(401);

    const ben = { id: 501, first_name: 'Ben', username: 'ben' };
    const chat = { id: -1001234567, type: 'supergroup' };
    // Confirm
    const t1 = fakeServices();
    const jobs: Promise<unknown>[] = [];
    await handleUpdate(env, { callback_query: { id: 'q1', from: ben, data: 'c:nf-2', message: { message_id: 77, chat } } }, { fetch: t1.fetch, background: (p) => jobs.push(p) });
    await Promise.all(jobs);
    expect(await env.DB.prepare(`SELECT tg_state, tg_by, tg_username FROM finding_posts WHERE finding_id = 'nf-2'`).first()).toMatchObject({ tg_state: 'confirmed', tg_by: 'Ben', tg_username: 'ben' });
    const reply = t1.calls.find((c) => c.url.endsWith('/sendMessage'))!.body as { text: string; reply_parameters: { message_id: number } };
    expect(reply.text).toMatch(/Confirmed mistake recorded · \d\d:\d\d \(Sri Lanka time\)\nConfirmed by: Ben \(@ben\)/);
    expect(reply.reply_parameters.message_id).toBe(77);
    expect(t1.calls.some((c) => c.url.endsWith('/editMessageReplyMarkup') && JSON.stringify(c.body).includes('"inline_keyboard":[]'))).toBe(true);
    const row = t1.calls.find((c) => c.method === 'PUT')!.body as { values: string[][] };
    expect(row.values[0]![5]).toMatch(/Slow reply\.\nConfirmed on TG by Ben \(@ben\) · \d\d-\d\d-\d{4}/);
    // A second press does nothing.
    const t1b = fakeServices();
    await handleUpdate(env, { callback_query: { id: 'q1b', from: ben, data: 'w:nf-2', message: { message_id: 77, chat } } }, { fetch: t1b.fetch });
    expect(t1b.calls.some((c) => c.url.endsWith('/sendMessage'))).toBe(false);

    // Withdraw: are you sure → yes → reason as a reply
    const t2 = fakeServices();
    await handleUpdate(env, { callback_query: { id: 'q2', from: ben, data: 'w:nf-3', message: { message_id: 77, chat } } }, { fetch: t2.fetch });
    expect(JSON.stringify(t2.calls.find((c) => c.url.endsWith('/editMessageReplyMarkup'))!.body)).toContain('wy:nf-3');
    await handleUpdate(env, { callback_query: { id: 'q3', from: ben, data: 'wy:nf-3', message: { message_id: 77, chat } } }, { fetch: t2.fetch });
    const ask = t2.calls.filter((c) => c.url.endsWith('/sendMessage')).pop()!.body as { text: string; reply_markup: { force_reply: boolean } };
    expect(ask.text).toContain('@ben please reply');
    expect(ask.reply_markup.force_reply).toBe(true);
    // Someone else's reply is not the reason.
    const t3 = fakeServices();
    await handleUpdate(env, { message: { message_id: 90, chat, from: { id: 999, first_name: 'Other' }, text: 'no', reply_to_message: { message_id: 77 } } }, { fetch: t3.fetch });
    expect(await env.DB.prepare(`SELECT tg_state FROM finding_posts WHERE finding_id = 'nf-3'`).first()).toMatchObject({ tg_state: 'waiting' });
    const jobs2: Promise<unknown>[] = [];
    await handleUpdate(env, { message: { message_id: 91, chat, from: ben, text: 'Agent asked first', reply_to_message: { message_id: 77 } } }, { fetch: t3.fetch, background: (p) => jobs2.push(p) });
    await Promise.all(jobs2);
    expect(await env.DB.prepare(`SELECT tg_state, tg_reason FROM finding_posts WHERE finding_id = 'nf-3'`).first()).toMatchObject({ tg_state: 'withdrawn', tg_reason: 'Agent asked first' });
    const rv = await env.DB.prepare(`SELECT reviewer_id, decision, comment FROM qa_reviews WHERE finding_id = 'nf-3' ORDER BY created_at DESC LIMIT 1`).first();
    expect(rv).toMatchObject({ reviewer_id: 'user-telegram', decision: 'rejected', comment: 'Withdrawn on Telegram by Ben (@ben): Agent asked first' });
    const texts = t3.calls.filter((c) => c.url.endsWith('/sendMessage')).map((c) => (c.body as { text: string }).text);
    expect(texts.some((t) => /Mistake withdrawn .*\nWithdrawn by: Ben \(@ben\)\nReason: "Agent asked first"/s.test(t))).toBe(true);
    // Withdrawn with the button: no second "withdrawn in the QA system" message.
    expect(texts.some((t) => t.includes('in the QA system'))).toBe(false);
    expect(t3.calls.some((c) => c.url.endsWith('/editMessageText') && (c.body as { text: string }).text.includes('WITHDRAWN'))).toBe(true);
    // The bot's question is deleted, so Telegram drops its "reply to" bar.
    expect(t3.calls.some((c) => c.url.endsWith('/deleteMessage'))).toBe(true);

    // A question nobody answers is removed after 30 minutes (the buttons stay).
    const { dropStaleAsks } = await import('../src/notify/webhook');
    const { loadSettings } = await import('../src/notify/settings');
    await env.DB.prepare(`UPDATE finding_posts SET ask_message_id = '88', ask_user_id = '501', ask_at = ?1 WHERE finding_id = 'nf-2'`).bind(Date.now() - 31 * 60_000).run();
    const t4 = fakeServices();
    const ns = await loadSettings(env.DB, env.PASSWORD_PEPPER);
    expect(await dropStaleAsks(env, ns, { fetch: t4.fetch })).toBe(1);
    expect((t4.calls.find((c) => c.url.endsWith('/deleteMessage'))!.body as { message_id: number }).message_id).toBe(88);
    expect(await env.DB.prepare(`SELECT ask_message_id FROM finding_posts WHERE finding_id = 'nf-2'`).first()).toMatchObject({ ask_message_id: null });
  });

  it('a mistake added by hand is confirmed at once and sent like a rule finding', async () => {
    const admin = await loginAs('super_admin');
    await env.DB.batch([await insertSessionStatement({ id: 'nt-2', externalId: 'NT-2', agentId: 'agent-nt' })]);
    await env.DB.prepare(`UPDATE chat_sessions SET workspace = 'INR', brand = 'Crickex', team_id = 'team-nt', qa_status = 'pass' WHERE id = 'nt-2'`).run();

    // A message that is not in the chat is refused; the list of choices comes with the chat.
    expect((await req(admin.cookie, '/api/chats/nt-2/manual-findings', { method: 'POST', json: { subject: 'Wrong Information', severity: 'major', messageSeq: 999, remark: 'Gave the wrong deposit limit.' } })).status).toBe(422);
    const chat = (await (await req(admin.cookie, '/api/chats/nt-2')).json()) as { mistakeSubjects: string[] };
    expect(chat.mistakeSubjects).toContain('Angry With Player');

    const r = await req(admin.cookie, '/api/chats/nt-2/manual-findings', {
      method: 'POST',
      json: { subject: 'Wrong Information', severity: 'major', remark: 'Told the player the deposit limit is 500; it is 1,000.', screenshotUrl: 'https://prnt.sc/manual' },
    });
    expect(r.status).toBe(201);
    const { id } = (await r.json()) as { id: string };
    const f = await env.DB.prepare(`SELECT rule_code, sop_defined, category, severity, message_seq FROM qa_findings WHERE id = ?1`).bind(id).first();
    expect(f).toMatchObject({ rule_code: 'MANUAL-WRONG-INFORMATION', sop_defined: 0, category: 'other', severity: 'major', message_seq: 0 });
    expect(await env.DB.prepare(`SELECT decision FROM qa_reviews WHERE finding_id = ?1`).bind(id).first()).toMatchObject({ decision: 'confirmed' });

    // The chat shows it as added by hand.
    const after = (await (await req(admin.cookie, '/api/chats/nt-2')).json()) as { findings: { id: string; manual: { subject: string } | null; human: { decision: string } }[] };
    expect(after.findings.find((x) => x.id === id)).toMatchObject({ manual: { subject: 'Wrong Information' }, human: { decision: 'confirmed' } });

    // Sent: subject and remark in the Telegram message and the Sheet row.
    const svc = fakeServices();
    await env.DB.batch([enqueueStmt(env.DB, id, 'nt-2')]);
    await processNotifications(env, { fetch: svc.fetch });
    const text = (svc.calls.find((c) => c.url.endsWith('/sendMessage'))!.body as { text: string }).text;
    expect(text).toContain('Wrong Information');
    expect(text).toContain('deposit limit is 500');
    expect(text).toContain('https://prnt.sc/manual');
    const row = (svc.calls.find((c) => c.method === 'PUT')!.body as { values: string[][] }).values[0]!;
    expect(row[2]).toBe('Wrong Information');

    // The mistake list can be changed (Notifications).
    const put = await req(admin.cookie, '/api/notify/subject-list', { method: 'PUT', json: { subjects: ['Wrong Information', 'Rude Tone', 'wrong information'] } });
    expect(((await put.json()) as { subjects: string[] }).subjects).toEqual(['Wrong Information', 'Rude Tone']);
  });
});
