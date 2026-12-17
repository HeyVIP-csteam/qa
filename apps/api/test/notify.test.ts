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
    expect(svc2.calls.some((c) => c.url.endsWith('/sendMessage'))).toBe(false);
    const edit = svc2.calls.find((c) => c.url.endsWith('/editMessageText'))!;
    expect((edit.body as { text: string }).text).toMatch(/WITHDRAWN.*Agent asked in Urdu/s);
    const del = svc2.calls.find((c) => c.url.includes(':batchUpdate'))!;
    expect((del.body as { requests: { deleteRange: unknown }[] }).requests[0]!.deleteRange).toEqual({
      range: { sheetId: 5, startRowIndex: 3, endRowIndex: 4, startColumnIndex: 0, endColumnIndex: 8 },
      shiftDimension: 'ROWS',
    });
    expect(await env.DB.prepare(`SELECT state FROM finding_posts WHERE finding_id = 'nf-1'`).first()).toMatchObject({ state: 'withdrawn' });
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
});
