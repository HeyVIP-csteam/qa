import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { loginAs, req } from './auth-helpers';

const V1_TEXT = {
  format: 'docx',
  pageCount: null,
  blocks: [
    { id: 'b1', page: null, section: null, kind: 'heading', text: 'Deposit not received' },
    { id: 'b2', page: null, section: 'Deposit not received', kind: 'paragraph', text: 'Agents must ask the customer for the UTR number. Refunds take 7 working days.' },
    { id: 'b3', page: null, section: 'Deposit not received', kind: 'paragraph', text: 'Never promise a bonus to the customer.' },
  ],
};
// v2: the refund sentence changed, the UTR and bonus sentences stayed.
const V2_TEXT = {
  ...V1_TEXT,
  blocks: [
    V1_TEXT.blocks[0],
    { id: 'b2', page: null, section: 'Deposit not received', kind: 'paragraph', text: 'Agents must ask the customer for the UTR number. Refunds take 5 working days.' },
    V1_TEXT.blocks[2],
  ],
};
const SHA = 'a'.repeat(64);

let manager: string;
let reviewer: string;
let admin: string;
let docId: string;
let v1: string;

const latestRuleSet = async () => {
  const r = await env.DB.prepare(`SELECT version, rules_snapshot_json FROM rule_sets ORDER BY version DESC LIMIT 1`).first<{ version: number; rules_snapshot_json: string }>();
  return { version: r?.version ?? 0, codes: r ? (JSON.parse(r.rules_snapshot_json) as { ruleCode: string }[]).map((x) => x.ruleCode) : [] };
};

beforeAll(async () => {
  manager = (await loginAs('qa_manager')).cookie;
  reviewer = (await loginAs('qa_reviewer')).cookie;
  admin = (await loginAs('admin')).cookie;
});

describe('SOP documents and versions', () => {
  it('creates a document; the first version goes live; the original file is stored and downloadable', async () => {
    const d = await req(admin, '/api/sop/documents', { method: 'POST', json: { code: 'dep', title: 'Deposit issues', category: 'Payments' } });
    expect(d.status).toBe(201);
    docId = ((await d.json()) as { id: string }).id;
    expect((await req(admin, '/api/sop/documents', { method: 'POST', json: { code: 'DEP', title: 'x' } })).status).toBe(409);

    const v = await req(admin, `/api/sop/documents/${docId}/versions`, { method: 'POST', json: { fileName: 'Deposit SOP.docx', fileType: 'docx', fileSize: 11, sha256: SHA, text: V1_TEXT } });
    expect(v.status).toBe(201);
    const vb = (await v.json()) as { id: string; versionNo: number; status: string; uploadPath: string };
    expect(vb).toMatchObject({ versionNo: 1, status: 'active' });
    v1 = vb.id;

    const bytes = new TextEncoder().encode('hello world');
    const up = await app.request(
      vb.uploadPath,
      { method: 'PUT', headers: { cookie: admin, 'content-type': 'application/octet-stream', 'x-icx-upload': '1', 'content-length': String(bytes.length) }, body: bytes },
      env,
    );
    expect(up.status).toBe(200);
    const dl = await req(admin, `/api/sop/versions/${v1}/file`);
    expect(await dl.text()).toBe('hello world');
    expect(dl.headers.get('content-disposition')).toContain('Deposit%20SOP.docx');
    // Raw uploads without the upload header are refused (CSRF guard).
    expect((await app.request(vb.uploadPath, { method: 'PUT', headers: { cookie: admin, 'content-type': 'application/octet-stream' }, body: bytes }, env)).status).toBe(415);

    const text = (await (await req(manager, `/api/sop/versions/${v1}/text`)).json()) as { blocks: unknown[] };
    expect(text.blocks).toHaveLength(3);
    const detail = (await (await req(manager, `/api/sop/documents/${docId}`)).json()) as { versions: { clauseCount: number; candidateCount: number; hasFile: boolean }[] };
    expect(detail.versions[0]).toMatchObject({ clauseCount: 4, candidateCount: 3, hasFile: true });
  });

  it('refuses a version with no text (e.g. a scanned PDF)', async () => {
    const r = await req(admin, `/api/sop/documents/${docId}/versions`, {
      method: 'POST',
      json: { fileName: 'scan.pdf', fileType: 'pdf', fileSize: 10, sha256: SHA, text: { format: 'pdf', pageCount: 3, blocks: [{ id: 'b1', page: 1, section: null, kind: 'paragraph', text: '   ' }] } },
    });
    expect(r.status).toBe(422);
    expect(await r.json()).toMatchObject({ error: 'SOP_NO_TEXT' });
  });
});

describe('SOP rules', () => {
  let utrRule: string;
  let refundRule: string;
  let bonusRule: string;

  it('never accepts a source sentence that is not in the SOP', async () => {
    const r = await req(manager, `/api/sop/versions/${v1}/rules`, {
      method: 'POST',
      json: { excerpt: 'Agents may offer a 10% bonus.', title: 'x', category: 'sop_violation', severity: 'major' },
    });
    expect(r.status).toBe(422);
    expect(await r.json()).toMatchObject({ error: 'EXCERPT_NOT_IN_SOP' });
  });

  it('creates rules with codes per document; a rule without a type stays a candidate', async () => {
    const mk = async (json: object) => (await (await req(manager, `/api/sop/versions/${v1}/rules`, { method: 'POST', json })).json()) as { id: string; ruleCode: string };
    const a = await mk({
      excerpt: 'Agents must ask the customer for the UTR number.',
      title: 'Ask for UTR',
      category: 'incorrect_process',
      severity: 'major',
      ruleType: 'trigger_response',
      definition: { triggers: ['deposit not received', 'deposit nahi'], responses: ['UTR'] },
    });
    const b = await mk({ excerpt: 'Refunds take 7 working days.', title: 'Refund time', category: 'wrong_information', severity: 'critical', ruleType: 'fact_value', definition: { topics: ['refund'], correctValues: ['7 working days'] } });
    const c = await mk({ excerpt: 'never promise a bonus to the customer', title: 'No bonus promises', category: 'sop_violation', severity: 'critical' });
    expect([a.ruleCode, b.ruleCode, c.ruleCode]).toEqual(['SOP-DEP-001', 'SOP-DEP-002', 'SOP-DEP-003']);
    utrRule = a.id;
    refundRule = b.id;
    bonusRule = c.id;
    const bad = await req(manager, `/api/sop/versions/${v1}/rules`, { method: 'POST', json: { excerpt: 'Refunds take 7 working days.', title: 'x', category: 'other', severity: 'minor', ruleType: 'forbidden_phrase', definition: { phrases: [] } } });
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ error: 'RULE_DEFINITION_INVALID' });
  });

  it('approval needs sop.approve_rules and puts the rule into the rule set', async () => {
    expect((await req(reviewer, `/api/sop/rules/${utrRule}/approve`, { method: 'POST' })).status).toBe(403);
    expect((await req(manager, `/api/sop/rules/${bonusRule}/approve`, { method: 'POST' })).status).toBe(409); // candidate: no type yet
    expect((await req(manager, `/api/sop/rules/${utrRule}/approve`, { method: 'POST' })).status).toBe(200);
    expect((await req(manager, `/api/sop/rules/${refundRule}/approve`, { method: 'POST' })).status).toBe(200);
    expect((await latestRuleSet()).codes).toEqual(['SOP-DEP-001', 'SOP-DEP-002']);
    // A user who can only write rules cannot approve them.
    await env.DB.prepare(`DELETE FROM role_permissions WHERE role = 'qa_manager' AND permission = 'sop.approve_rules'`).run();
    const writer = (await loginAs('qa_manager')).cookie;
    expect((await req(writer, `/api/sop/rules/${utrRule}/approve`, { method: 'POST' })).status).toBe(403);
    await env.DB.prepare(`INSERT INTO role_permissions (role, permission) VALUES ('qa_manager', 'sop.approve_rules')`).run();
  });

  it('editing an approved rule takes it out of effect until approved again', async () => {
    const r = await req(manager, `/api/sop/rules/${refundRule}`, {
      method: 'PUT',
      json: { title: 'Refund time', category: 'wrong_information', severity: 'critical', ruleType: 'fact_value', definition: { topics: ['refund'], correctValues: ['7 working days'], wrongValues: ['3 days'] } },
    });
    expect(await r.json()).toMatchObject({ status: 'draft' });
    expect((await latestRuleSet()).codes).toEqual(['SOP-DEP-001']);
    await req(manager, `/api/sop/rules/${refundRule}/approve`, { method: 'POST' });
  });

  it('a rule can be limited to some currencies; it stays approved and other currencies skip it', async () => {
    const r = await req(manager, `/api/sop/rules/${refundRule}/currencies`, { method: 'PUT', json: { currencies: ['pkr'] } });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ currencies: ['PKR'] });
    const row = await env.DB.prepare(`SELECT status, currencies FROM sop_rules WHERE id = ?1`).bind(refundRule).first<{ status: string; currencies: string }>();
    expect(row).toMatchObject({ status: 'approved', currencies: '["PKR"]' });
    const snap = await env.DB.prepare(`SELECT rules_snapshot_json FROM rule_sets ORDER BY version DESC LIMIT 1`).first<{ rules_snapshot_json: string }>();
    const rules = JSON.parse(snap!.rules_snapshot_json) as { id: string; currencies?: string[] }[];
    expect(rules.find((x) => x.id === refundRule)?.currencies).toEqual(['PKR']);
    expect(rules.filter((x) => x.id !== refundRule).every((x) => x.currencies === undefined)).toBe(true);
    const { evaluateChat, DEFAULT_QA_THRESHOLDS } = await import('@icx/shared');
    const msgs = [
      { seq: 1, sender: 'customer', senderName: 'c', content: 'when is my refund?', sentAt: '2026-12-29T01:00:00Z' },
      { seq: 2, sender: 'agent', senderName: 'a', content: 'Your refund comes in 3 days', sentAt: '2026-12-29T01:01:00Z' },
    ];
    const rule = rules.filter((x) => x.id === refundRule) as never;
    expect(evaluateChat(rule, msgs as never, DEFAULT_QA_THRESHOLDS, { workspace: 'INR' }).findings).toHaveLength(0);
    expect(evaluateChat(rule, msgs as never, DEFAULT_QA_THRESHOLDS, { workspace: 'PKR' }).findings.length).toBeGreaterThan(0);
    expect(await (await req(manager, `/api/sop/rules/${refundRule}/currencies`, { method: 'PUT', json: { currencies: [] } })).json()).toMatchObject({ currencies: [] });
    expect((await req(reviewer, `/api/sop/rules/${refundRule}/currencies`, { method: 'PUT', json: { currencies: ['INR'] } })).status).toBe(403);
  });

  it('a new SOP version carries rules over; rules whose sentence changed must be re-confirmed', async () => {
    const v = (await (await req(admin, `/api/sop/documents/${docId}/versions`, { method: 'POST', json: { fileName: 'Deposit SOP v2.docx', fileType: 'docx', fileSize: 5, sha256: SHA, text: V2_TEXT } })).json()) as { id: string; status: string };
    expect(v.status).toBe('draft');
    const before = await latestRuleSet();
    const a = (await (await req(manager, `/api/sop/versions/${v.id}/activate`, { method: 'POST' })).json()) as { carried: number; reconfirm: number };
    expect(a).toMatchObject({ carried: 2, reconfirm: 1 });
    const after = await latestRuleSet();
    expect(after.version).toBeGreaterThan(before.version);
    expect(after.codes).toEqual(['SOP-DEP-001']); // the refund rule waits for re-confirmation
    const detail = (await (await req(manager, `/api/sop/documents/${docId}`)).json()) as { versions: { status: string }[]; rules: { ruleCode: string; versionNo: number; status: string; needsReconfirm: boolean }[] };
    expect(detail.versions.map((x) => x.status)).toEqual(['active', 'inactive']);
    const v2rules = detail.rules.filter((r) => r.versionNo === 2);
    expect(v2rules.map((r) => [r.ruleCode, r.status, r.needsReconfirm])).toEqual([
      ['SOP-DEP-001', 'approved', false],
      ['SOP-DEP-002', 'draft', true],
      ['SOP-DEP-003', 'candidate', false],
    ]);
    const reconfirm = (await (await req(manager, '/api/sop/rules?status=reconfirm')).json()) as { rules: unknown[] };
    expect(reconfirm.rules).toHaveLength(1);
  });

  it('the general checks (Not Defined in SOP) were removed: QA follows the uploaded SOP only', async () => {
    const list = (await (await req(manager, '/api/sop/rules?general=1')).json()) as { rules: unknown[] };
    expect(list.rules).toEqual([]);
  });

  it('deleting a document takes its rules out of effect', async () => {
    expect((await req(reviewer, `/api/sop/documents/${docId}`, { method: 'DELETE' })).status).toBe(403);
    expect((await req(admin, `/api/sop/documents/${docId}`, { method: 'DELETE' })).status).toBe(200);
    expect((await latestRuleSet()).codes).toEqual([]);
    const audit = await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action LIKE 'sop.%'`).first<{ n: number }>();
    expect(audit!.n).toBeGreaterThan(8);
  });
});

describe('Excel template upload: every row becomes a rule', () => {
  const XLSX_TEXT = {
    format: 'xlsx',
    pageCount: 1,
    blocks: [
      { id: 'b1', page: 1, section: null, kind: 'heading', text: 'SOP' },
      { id: 'b2', page: 1, section: 'Platforms', kind: 'row', text: 'Agents must never mention other platforms like six6s.', hint: { title: 'No other platforms', check: 'Must not say', words1: 'six6s; baji', severity: 'Critical', category: 'SOP Violation' } },
      { id: 'b3', page: 1, section: 'Response time', kind: 'row', text: 'When checking, the agent must tell the customer to wait.', hint: { title: 'Tell the customer to wait', severity: 'Minor' } },
    ],
  };
  it('creates the rules in effect for an approver, keeps rows without settings waiting, and only adds new rows', async () => {
    const owner = (await loginAs('super_admin')).cookie;
    const d = (await (await req(owner, '/api/sop/documents', { method: 'POST', json: { code: 'F1', title: 'ICX CS SOP' } })).json()) as { id: string };
    const v = (await (await req(owner, `/api/sop/documents/${d.id}/versions`, { method: 'POST', json: { fileName: 'ICX CS SOP.xlsx', fileType: 'xlsx', fileSize: 9, sha256: SHA, text: XLSX_TEXT } })).json()) as { id: string };
    const r = await req(owner, `/api/sop/versions/${v.id}/import`, { method: 'POST' });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ created: 2, inEffect: 1, waiting: 1, skipped: 0 });
    const rows = await env.DB.prepare(`SELECT title, status, section, default_severity FROM sop_rules WHERE version_id = ?1 ORDER BY rule_code`).bind(v.id).all();
    expect(rows.results).toMatchObject([
      { title: 'No other platforms', status: 'approved', section: 'Platforms', default_severity: 'critical' },
      { title: 'Tell the customer to wait', status: 'candidate', section: 'Response time' },
    ]);
    expect((await latestRuleSet()).codes).toContain('SOP-F1-001');
    // Uploading the same rows again adds nothing.
    const d2 = (await (await req(owner, '/api/sop/documents', { method: 'POST', json: { code: 'F2', title: 'again' } })).json()) as { id: string };
    const v2 = (await (await req(owner, `/api/sop/documents/${d2.id}/versions`, { method: 'POST', json: { fileName: 'again.xlsx', fileType: 'xlsx', fileSize: 9, sha256: SHA, text: XLSX_TEXT } })).json()) as { id: string };
    expect(await (await req(owner, `/api/sop/versions/${v2.id}/import`, { method: 'POST' })).json()).toMatchObject({ created: 0, skipped: 2 });
  });
});

describe('Add single SOP', () => {
  it('adds one typed rule, in effect at once for an approver, and refuses the same sentence twice', async () => {
    const owner = (await loginAs('super_admin')).cookie;
    const json = { title: 'Ask are we still connected', category: 'sop_violation', severity: 'minor', ruleType: 'forbidden_phrase', definition: { phrases: ['go away'] }, topic: 'Closing', sentence: 'Agents must never tell the customer to go away.' };
    const r = await req(owner, '/api/sop/single', { method: 'POST', json });
    expect(r.status).toBe(201);
    const b = (await r.json()) as { ruleCode: string; status: string };
    expect(b).toMatchObject({ status: 'approved' });
    expect((await latestRuleSet()).codes).toContain(b.ruleCode);
    const row = await env.DB.prepare(`SELECT section, sop_excerpt FROM sop_rules WHERE rule_code = ?1`).bind(b.ruleCode).first();
    expect(row).toMatchObject({ section: 'Closing', sop_excerpt: json.sentence });
    expect((await req(owner, '/api/sop/single', { method: 'POST', json })).status).toBe(409);
  });
});

describe('sentence follows changed numbers', () => {
  it('changes "3 times" to "5 times" and "2 minutes" to "1 minute"', async () => {
    const { syncNumbers } = await import('../src/routes/sop');
    expect(syncNumbers('the same text message must not be sent 3 times.', { duplicateTimes: 3 }, { duplicateTimes: 5 })).toBe('the same text message must not be sent 5 times.');
    expect(syncNumbers('wait at least 2 minutes for the reply. Closing within 2 minutes', { minCloseMinutes: 2 }, { minCloseMinutes: 1 })).toBe('wait at least 1 minute for the reply. Closing within 1 minute');
    expect(syncNumbers('within 3 agent replies, 12 times', { withinAgentMessages: 3 }, { withinAgentMessages: 2 })).toBe('within 2 agent replies, 12 times');
  });
});
