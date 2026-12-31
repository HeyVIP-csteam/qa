// Preview build only (VITE_DEMO=1): answers the API with sample data, nothing is saved. Never in the real app.
import { PERMISSIONS, DEFAULT_QA_THRESHOLDS, USAGE_DEFINITIONS, defaultUsageLimits } from '@icx/shared';

const tgdef: Record<string, string> = {
  tg_buttons: '1', tg_reminder: '1', reminder_days: '7', tz: 'Asia/Colombo', tz_label: 'Sri Lanka time',
  btn_confirm: '✅ Confirm', btn_withdraw: '↩️ Withdraw', ask_sure: 'Withdraw this mistake?', btn_yes: 'Yes, withdraw', btn_no: 'No',
  msg_confirmed: '✅ Confirmed mistake recorded · {time} ({tz})\nConfirmed by: {name}',
  msg_ask_reason: '{mention} please reply to this message with the reason for withdrawing.',
  msg_withdrawn: '↩️ Mistake withdrawn · {time} ({tz})\nWithdrawn by: {name}\nReason: "{reason}"',
  msg_reminder: '⏰ Reminder: this mistake is still waiting for Confirm or Withdraw. {tags}',
  remark_confirmed: 'Confirmed on TG by {name} · {date} {time} ({tz})',
  msg_web_withdrawn: '↩️ Withdrawn in the QA system by {name} · {time} ({tz})\nReason: "{reason}"',
  msg_web_confirmed: '✅ Confirmed again in the QA system by {name} · {time} ({tz})',
};
const tpl = 'Hi team please review this chat thanks\n{tags}\n\n<b>Brand :</b> {brand}\n<b>Date :</b> {date}\n<b>Agent name:</b> {agent}\n<b>Screenshot Link：</b> {screenshot}\n<b>Chat Link :</b> {chat_link}\n\n<b>Mistake :</b> {subject}\n\n<b>Remark:</b>\n{remark}';
const T = (id: string, ws: string, ty: string, g: string | null, sheets: { year: number; sheetId: string }[], on: boolean) => ({
  id, workspace: ws, teamType: ty, tgChatId: g, sheetId: null, sheetEnabled: on, tags: '@ivenlim4577 @abdullahpkr202', template: null, topics: [], sheets,
});
/** Built only when the preview starts, so none of this sample data ends up in the real build. */
function demoData() {
const now = new Date().toISOString();
const day = now.slice(0, 10);

const DEMO_AGENTS = [
  ['AD', 'Allaundi', 'PKR', 'CX&MP&BJ', 'internal', '5 min'],
  ['Abdullah Shafique', 'Abdullah Shafique', 'PKR', 'CX&MP&BJ', 'outsource', null],
  ['Adrena Mikela', 'Adrena Mikela', 'INR', 'India', 'outsource', null],
  ['Aishu', 'Sivaraj Krishna Kumar', 'INR', 'CX', 'internal', 'on'],
  ['Aizal', 'Aizal Ahad', 'PKR', 'SBJ&KV&SB&HB&DP', 'outsource', null],
  ['Akhila', 'Manoharan Akilan', 'INR', 'CX', 'internal', 'on'],
].map(([name, real, ws, team, ty, on], i) => ({
  id: `a${i}`, agentCode: `A${i}`, name, realName: real, agentType: ty, email: `${String(name).toLowerCase().replace(/\W+/g, '.')}@example.com`, kind: 'agent', teamId: null, teamName: team, supervisorUserId: null, supervisorName: null, status: 'active', workspace: ws, online: on === 'on' ? 1 : 0, lastActive: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(),
}));

const DATA: Record<string, unknown> = {
  '/auth/me': { user: { id: 'demo', email: 'owner@example.com', name: 'Owner (preview)', role: 'super_admin', teamId: null, permissions: PERMISSIONS } },
  '/settings': {
    usageLimits: defaultUsageLimits(),
    usageDefinitions: USAGE_DEFINITIONS,
    qaThresholds: DEFAULT_QA_THRESHOLDS,
    translation: { defaultTargetLang: 'en', perUserDailyNeurons: 2000 },
    translationTargets: ['en', 'zh'],
  },
  '/icx/config': {
    config: { enabled: true, workspaces: [{ key: 'INR', id: 'cd812f84', enabled: true }, { key: 'PKR', id: 'ab12cd34', enabled: true }], statuses: ['CLOSED'], backfillHours: 24, overlapHours: 2, sessionsPerRun: 20, readBotOnly: false, chatLinkPattern: '' },
    account: { email: 'qa-reader@example.com', hasPassword: true },
    accountUnreadable: false, triggerConfigured: true, lastTriggerAt: now, lastTestOkAt: now, loginBlockedUntil: null, serverConfigured: true,
  },
  '/icx/status': {
    queue: { pending: 3, done: 12840, failed: 0 },
    storedTotal: 128400,
    days: [{ date: day, runs: 820, listed: 5200, queued: 3100, stored: 3080, duplicates: 12, conflicts: 0, failed: 0, icxRequests: 24000, lastRunAt: now }],
    workspaces: [
      { workspaceId: 'cd812f84', highWaterMs: Date.now(), scanOffset: 0, lastListAt: now, lastOkAt: now, lastError: null, lastErrorAt: null },
      { workspaceId: 'ab12cd34', highWaterMs: Date.now(), scanOffset: 0, lastListAt: now, lastOkAt: now, lastError: null, lastErrorAt: null },
    ],
    errors: [
      ...Array.from({ length: 10 }, (_, i) => ({ id: i + 1, sessionId: i % 2 ? '61e050ba-5f2a-4130-8902-6d908123519e' : '94acd9aa-897f-4907-afdf-c28b5ec2fafd', workspace: 'INR', kind: 'conflict', reason: 'ICX has a newer version, but the stored chat was already reviewed: original kept', at: `2026-12-${18 - Math.floor(i / 2)}T0${i % 2 ? 6 : 8}:15:00Z` })),
      ...['258fb7bd-c911-42c4-9854-69640a59170f', 'ba6504ff-8844-4582-bb14-21a310a97dab', 'dd597ed0-b6a6-4e88-93a1-2e55d6bb1431', '8c18e36e-7caf-4b5f-94e7-5f8681c6f1dc', '15cd8dff-0dfe-4579-8854-6e3bb3ef8c62'].map((sid, i) => ({ id: 20 + i, sessionId: sid, workspace: i ? 'INR' : 'PKR', kind: 'conflict', reason: 'ICX has a newer version, but the stored chat was already reviewed: original kept', at: `2026-12-13T0${i + 1}:12:00Z` })),
      { id: 40, sessionId: '7d2e1a90-1111-4c2b-9a77-0c4e5b6d7f80', workspace: 'PKR', kind: 'failed', reason: 'ICX returned 502 three times; will retry on the next run', at: '2026-12-17T03:40:00Z' },
    ],
    failed: [],
  },
  '/icx/bot-chats': { count: 0, deleting: false, deleted: 0 },
  '/notify': {
    enabled: true,
    telegram: { set: true, bot: 'QA_Monitoring_cs_Bot' },
    google: { set: true, email: 'qa-monitoring@example.iam.gserviceaccount.com' },
    template: tpl, defaultTemplate: tpl,
    placeholders: ['tags', 'severity', 'date', 'agent', 'brand', 'subject', 'rule', 'remark', 'chat_link', 'screenshot', 'pic'].map((key) => ({ key, text: key })),
    tg: { settings: tgdef, defaults: tgdef, connected: false },
    targets: [
      T('INR:internal', 'INR', 'internal', '-1001234567890', [{ year: 2026, sheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz012' }], true),
      T('INR:outsource', 'INR', 'outsource', '-1009876543210', [], false),
      T('PKR:internal', 'PKR', 'internal', null, [{ year: 2026, sheetId: '1ZyXwVuTsRqPoNmLkJiHgFeDcBa012' }], true),
      T('PKR:outsource', 'PKR', 'outsource', '-1005555555555', [], false),
    ],
    brands: { INR: ['Crickex India', 'Baji India'], PKR: ['Crickex Pakistan', 'SBJ66 Pakistan', 'KV8 Pakistan'] },
    subjects: ['No Reply', 'No Follow SOP', 'Late Reply', 'Wrong Information', 'Angry With Player', 'No solution', 'No explanation', 'Warning letter', 'Verbal warning'],
    rules: [
      { code: 'SOP-F1-008', title: 'Later replies within 3 minutes', subject: 'Late Reply', suggested: 'Late Reply' },
      { code: 'SOP-F1-021', title: "Share only the chat's own brand", subject: null, suggested: 'Wrong Information' },
    ],
    recent: [],
  },
};
const msgs = [
  { seq: 1, sender: 'customer', senderName: 'mahmoodk123', content: 'Mera deposit abhi tak add nahi hua', sentAt: '2026-12-18T06:49:00Z' },
  { seq: 2, sender: 'agent', senderName: 'Yousuf Raza', content: 'Sir aap ka deposit 5 minute mein add ho jayega, minimum deposit 500 hai.', sentAt: '2026-12-18T06:52:00Z' },
  { seq: 3, sender: 'customer', senderName: 'mahmoodk123', content: '1000 se kam nahi hota?', sentAt: '2026-12-18T06:55:00Z' },
  { seq: 4, sender: 'agent', senderName: 'Yousuf Raza', content: 'Aap bar bar same sawal kyun pooch rahe ho? Main ne bata diya.', sentAt: '2026-12-18T06:59:00Z' },
  { seq: 5, sender: 'customer', senderName: 'mahmoodk123', content: 'ok', sentAt: '2026-12-18T07:03:00Z' },
];
const finding = {
  id: 'f-rule', messageSeq: 4, ruleCode: 'SOP-F1-008', sopDefined: true, category: 'poor_customer_handling', severity: 'minor', findingType: 'confirmed', confidence: 0.95,
  matchedText: null, reason: 'Reply took 4 min after message #3; the limit is 3 min.', recommendedReply: null, notMistakeWhen: null, aiReview: null,
  evidence: { ruleTitle: 'Later replies within 3 minutes' }, ruleSetVersion: 44, createdAt: now, human: { decision: null, severity: null }, reviews: [], screenshotUrl: null, notify: null, manual: null,
};
const chat = {
  chat: { id: 'demo-chat', externalChatId: '0ab7230d-a210-4f2d-b14c-be97fdcc94c9', source: 'icx', workspace: 'PKR', brand: 'Crickex Pakistan', channel: 'live-chat', customerRef: null, customerUsername: 'mahmoodk123',
    startedAt: '2026-12-18T06:49:00Z', endedAt: '2026-12-18T07:03:00Z', language: 'ur', messageCount: 5, archived: false, agent: { id: 'a1', name: 'Yousuf Raza', code: 'YR', team: 'CX&MP&BJ', kind: 'agent' }, icxLink: null },
  messages: msgs, mediaTexts: {},
  ai: { status: 'review', score: 95, findingCount: 1, criticalCount: 0, ruleSetVersion: 44, evaluatedAt: now, sampled: false, aiReviewedAt: null },
  human: { status: null, reviewedAt: null, reviewedBy: null },
  findings: [finding] as Record<string, unknown>[], chatReviews: [], can: { review: true, override: true, recheck: true, aiReview: true }, reviewedFindings: false,
  mistakeSubjects: ['No Reply', 'No Follow SOP', 'Late Reply', 'Wrong Information', 'Angry With Player', 'No solution', 'No explanation', 'Warning letter', 'Verbal warning'],
};
DATA['/chats/demo-chat'] = chat;
DATA['/chats/facets'] = { workspaces: ['INR', 'PKR'], agents: [], needsReview: 1 };
DATA['/chats'] = { nextCursor: null, chats: [{ id: 'demo-chat', externalChatId: chat.chat.externalChatId, source: 'icx', workspace: 'PKR', brand: 'Crickex Pakistan', channel: 'live-chat', startedAt: chat.chat.startedAt, endedAt: chat.chat.endedAt, language: 'ur', messageCount: 5, qaStatus: 'review', qaScore: 95, findingCount: 1, criticalCount: 0, majorCount: 0, minorCount: 1, ofiCount: 0, humanStatus: null, reviewedAt: null, sampled: false, agentId: 'a1', agentName: 'Yousuf Raza', agentCode: 'YR', customerUsername: 'mahmoodk123', preview: 'ok' }] };
DATA['/chats/demo-chat/translation'] = { target: 'en', targets: ['en'], translations: {}, skipped: {}, remaining: 100 };
return { now, DEMO_AGENTS, DATA, chat };
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

const demoRuleCurrencies = new Map<string, string[]>();

const DEMO_TITLES: Record<string, string> = { daily: 'QA summary', agent: 'Agent performance', team: 'Team performance', category: 'Mistakes by category', sop: 'SOP compliance by rule', critical: 'Critical findings', repeat: 'Repeat mistakes', reading: 'Reading check' };
const REVIEW_COLS = [
  { key: 'found', label: 'Total found', kind: 'int' }, { key: 'pending', label: 'Pending review', kind: 'int' }, { key: 'reviewed', label: 'Reviewed', kind: 'int' },
  { key: 'confirmed', label: 'Confirmed', kind: 'int' }, { key: 'rejected', label: 'Rejected', kind: 'int' }, { key: 'accuracy', label: 'Accuracy', kind: 'pct' },
  { key: 'critical', label: 'Critical', kind: 'int' }, { key: 'major', label: 'Major', kind: 'int' }, { key: 'minor', label: 'Minor', kind: 'int' },
];
const AUTO_COLS = [{ key: 'passRate', label: 'Pass rate (auto)', kind: 'pct' }, { key: 'fail', label: 'Failed chats (auto)', kind: 'int' }, { key: 'avgScore', label: 'Avg score (auto)', kind: 'score' }, { key: 'sopCompliance', label: 'SOP compliance (auto)', kind: 'pct' }];
function demoNums(seed: number, chats?: number) {
  const found = 8 + (seed * 37) % 40;
  const pending = Math.round(found * (0.15 + ((seed * 13) % 20) / 100));
  const confirmed = Math.round((found - pending) * (0.35 + ((seed * 7) % 30) / 100));
  const rejected = found - pending - confirmed;
  const critical = Math.round(confirmed * 0.08);
  const major = Math.round(confirmed * 0.35);
  const c = { found, pending, reviewed: confirmed + rejected, confirmed, rejected, accuracy: confirmed + rejected ? confirmed / (confirmed + rejected) : null, critical, major, minor: confirmed - critical - major };
  if (chats === undefined) return c;
  return { ...c, chats, per100: (confirmed / chats) * 100, passRate: 0.995 - ((seed * 3) % 7) / 1000, fail: (seed * 5) % 4, avgScore: 99.6 + ((seed * 3) % 4) / 10, sopCompliance: 0.93 + ((seed * 11) % 6) / 100 };
}
function demoSum(rows: Record<string, unknown>[], keys: string[]) {
  const t: Record<string, number | null> = {};
  for (const k of keys) t[k] = rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  t.reviewed = (t.confirmed ?? 0) + (t.rejected ?? 0);
  t.accuracy = t.reviewed ? (t.confirmed ?? 0) / t.reviewed : null;
  if (t.chats) t.per100 = ((t.confirmed ?? 0) / t.chats) * 100;
  return t;
}
function demoReport(type: string, ps: URLSearchParams) {
  const from = ps.get('from') ?? '2026-12-02';
  const to = ps.get('to') ?? '2026-12-31';
  const KEYS = ['chats', 'found', 'pending', 'confirmed', 'rejected', 'critical', 'major', 'minor', 'fail'];
  const base = { type, title: DEMO_TITLES[type], range: { from, to }, note: null, truncated: false, search: null, generatedAt: new Date().toISOString() };
  const metric = [{ key: 'chats', label: 'Chats checked', kind: 'int' }, ...REVIEW_COLS, { key: 'per100', label: 'Mistakes / 100 chats', kind: 'dec2' }, ...AUTO_COLS];
  const agents = ['Daemon Kane', 'Deepak Yadav', 'Darsh Singh', 'Joan Costa', 'Sivaraj Krishna Kumar', 'Faris Khan', 'Ayesha', 'Abdullah Shafique'];
  if (type === 'daily') {
    const rows: Record<string, unknown>[] = [];
    for (let d = Date.parse(`${to}T00:00:00Z`), i = 0; d >= Date.parse(`${from}T00:00:00Z`); d -= 86_400_000, i++) {
      const day = new Date(d).toISOString().slice(0, 10);
      rows.push({ period: day, ...demoNums(i + 3, 2200 + ((i * 97) % 700)), drill: { from: day, to: day } });
    }
    return { ...base, columns: [{ key: 'period', label: 'Date', kind: 'text' }, ...metric], rows, totals: { period: 'Total', ...demoSum(rows, KEYS), passRate: 0.998, avgScore: 99.8, sopCompliance: 0.96 } };
  }
  if (type === 'agent' || type === 'team') {
    const names = type === 'agent' ? agents : ['India', 'BV INR', 'CX&MP&BJ', 'Mon AI (PKR)', 'SBJ&KV&SB&HB'];
    const rows = names.map((n, i) => ({ name: n, code: type === 'agent' ? `OINR-0${i + 1}` : undefined, team: type === 'agent' ? (i < 5 ? 'India' : 'CX&MP&BJ') : undefined, agents: type === 'team' ? 3 + i : undefined, ...demoNums(i + 1, 600 + ((i * 331) % 1200)), drill: { agentId: `a${i}` } }));
    const cols = type === 'agent' ? [{ key: 'name', label: 'Agent', kind: 'text' }, { key: 'code', label: 'Agent ID', kind: 'text' }, { key: 'team', label: 'Team', kind: 'text' }, ...metric] : [{ key: 'name', label: 'Team', kind: 'text' }, { key: 'agents', label: 'Agents', kind: 'int' }, ...metric];
    return { ...base, columns: cols, rows, totals: { name: 'Total', ...demoSum(rows, KEYS), passRate: 0.998, avgScore: 99.8, sopCompliance: 0.96 } };
  }
  if (type === 'category') {
    const cats = ['Response time', 'SOP violation', 'Wrong information', 'Poor customer handling', 'Rude / unprofessional'];
    const rows = cats.map((label, i) => ({ label, ...demoNums(i + 2), agents: 4 + i, drill: { category: label } }));
    const t = demoSum(rows, KEYS.slice(1));
    return { ...base, columns: [{ key: 'label', label: 'Category', kind: 'text' }, ...REVIEW_COLS, { key: 'share', label: 'Share of confirmed', kind: 'pct' }, { key: 'agents', label: 'Agents involved', kind: 'int' }], rows: rows.map((r) => ({ ...r, share: t.confirmed ? r.confirmed / t.confirmed : null })), totals: { label: 'Total', ...t, share: 1 } };
  }
  if (type === 'sop') {
    const rules = [['SOP-F1-008', 'Later replies within 3 minutes', 'Minor'], ['SOP-F1-007', 'First reply within 2 minutes', 'Minor'], ['SOP-F1-020', 'Do not close the chat too early', 'Minor'], ['SOP-F1-021', "Share only the chat's own brand", 'Major'], ['SOP-F2-001', 'Warnings in order: first, second, third, then close', 'Major'], ['SOP-F1-011', 'No rude language', 'Critical']];
    const rows = rules.map(([c, t, sv], i) => ({ ruleCode: c, title: t, doc: 'F1', severityLabel: sv, ...demoNums(i + 4), agents: 3 + i, drill: { ruleCode: c } }));
    const t = demoSum(rows, KEYS.slice(1));
    return { ...base, columns: [{ key: 'ruleCode', label: 'Rule', kind: 'text' }, { key: 'title', label: 'Title', kind: 'text' }, { key: 'doc', label: 'SOP', kind: 'text' }, { key: 'severityLabel', label: 'Severity', kind: 'text' }, ...REVIEW_COLS.slice(0, 6), { key: 'agents', label: 'Agents', kind: 'int' }, { key: 'per100', label: 'Mistakes / 100 chats', kind: 'dec2' }], rows: rows.map((r) => ({ ...r, per100: (r.confirmed / 75000) * 100 })), totals: { ruleCode: 'Total', ...t } };
  }
  if (type === 'critical') {
    const rows = demoReportFindings(new URLSearchParams({ severity: 'critical' })).rows;
    const n = (st: string) => rows.filter((r) => r.human.startsWith(st)).length;
    return { ...base, columns: DEMO_FINDING_COLS, rows, totals: { summaryOnly: true, found: rows.length, pending: n('Pending'), reviewed: n('Confirmed') + n('Rejected'), confirmed: n('Confirmed'), rejected: n('Rejected'), accuracy: n('Confirmed') / Math.max(1, n('Confirmed') + n('Rejected')), critical: n('Confirmed'), major: 0, minor: 0 } };
  }
  const rows = agents.slice(0, 6).map((a, i) => ({ agent: a, team: 'India', ruleCode: 'SOP-F1-008', title: 'Later replies within 3 minutes', ...demoNums(i + 7), lastDate: to, drill: { agentId: `a${i}`, ruleCode: 'SOP-F1-008' } }));
  return { ...base, columns: [{ key: 'agent', label: 'Agent', kind: 'text' }, { key: 'team', label: 'Team', kind: 'text' }, { key: 'ruleCode', label: 'Rule', kind: 'text' }, { key: 'title', label: 'Title', kind: 'text' }, ...REVIEW_COLS.slice(0, 6), { key: 'lastDate', label: 'Last time', kind: 'date' }], rows, totals: { agent: 'Total', ...demoSum(rows, KEYS.slice(1)) }, note: 'The same agent with the same rule found at least 3 times in the period.' };
}
const DEMO_FINDING_COLS = [
  { key: 'date', label: 'Date', kind: 'date' }, { key: 'agent', label: 'Agent', kind: 'text' }, { key: 'chat', label: 'Chat / message', kind: 'chat' }, { key: 'ruleCode', label: 'Rule', kind: 'text' },
  { key: 'severityLabel', label: 'Severity', kind: 'text' }, { key: 'categoryLabel', label: 'Category', kind: 'text' }, { key: 'reason', label: 'What was found', kind: 'text' }, { key: 'matchedText', label: 'Quoted text', kind: 'text' }, { key: 'human', label: 'Status', kind: 'text' },
];
function demoReportFindings(ps: URLSearchParams) {
  const review = ps.get('review');
  const sev = ps.get('severity');
  const all = Array.from({ length: 40 }, (_, i) => {
    const st = i % 3 === 0 ? 'Pending' : i % 3 === 1 ? 'Confirmed' : 'Rejected';
    const sv = sev ?? (['critical', 'major', 'minor'][i % 3] as string);
    return { id: `rf${i}`, date: `2026-12-${String(30 - (i % 28)).padStart(2, '0')}`, agent: ['Daemon Kane', 'Joan Costa', 'Faris Khan', 'Ayesha'][i % 4], chat: { chatId: `c${i}`, seq: 4 + (i % 9), label: `0ad7ec05-cc9e #${4 + (i % 9)}` }, ruleCode: 'SOP-F1-008', severity: sv, severityLabel: sv[0]!.toUpperCase() + sv.slice(1), categoryLabel: 'Response time', reason: `Sample: reply took 3 min ${10 + i} s; the limit is 3 min.`, matchedText: '', human: st };
  });
  const rows = all.filter((r) => !review || (review === 'not_reviewed' ? r.human === 'Pending' : review === 'reviewed' ? r.human !== 'Pending' : r.human.toLowerCase() === review));
  return { columns: DEMO_FINDING_COLS, rows, truncated: false, chatCount: rows.length };
}


/** Sample QA mistake report data (sizes like a real month). */
function demoQaReport(workspace: string | null) {
  const names = ['Darsh', 'Ayush', 'Faris Khan', 'Lavanya', 'Rohan Sharma', 'Gautam Sharma', 'Sana Ali', 'Usman Tariq', 'Priya Nair', 'Hamza Iqbal', 'Neha Gupta', 'Bilal Ahmed'];
  const teams = [
    { id: 't-inr-in', name: 'INR Internal', workspace: 'INR', brand: null, teamType: 'internal' },
    { id: 't-inr-out', name: 'INR Outsource', workspace: 'INR', brand: null, teamType: 'outsource' },
    { id: 't-pkr-in', name: 'PKR Internal', workspace: 'PKR', brand: null, teamType: 'internal' },
    { id: 't-pkr-out', name: 'PKR Outsource', workspace: 'PKR', brand: null, teamType: 'outsource' },
  ].filter((t) => !workspace || t.workspace === workspace);
  const agents = Array.from({ length: 48 }, (_, i) => ({ id: `a${i}`, name: `${names[i % names.length]} ${Math.floor(i / names.length) + 1}`, code: `C${100 + i}`, agentType: i % 4 < 2 ? 'internal' : 'outsource', teamId: `t-${i % 8 < 4 ? 'inr' : 'pkr'}-${i % 4 < 2 ? 'in' : 'out'}` }))
    .filter((a) => teams.some((t) => t.id === a.teamId));
  const days = Array.from({ length: 29 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
  const rules = ['Later replies within 3 minutes', 'Ask "anything else?" before closing', 'Send a greeting / welcome message', 'Do not close the chat too early', 'Give the next step when money did not arrive', 'No rude language'];
  const findings = Array.from({ length: 800 }, (_, i) => {
    const a = agents[(i * 7) % agents.length]!;
    return { id: `f${i}`, date: days[i % days.length]!, agentId: a.id, teamId: a.teamId, workspace: a.teamId.includes('inr') ? 'INR' : 'PKR', brand: a.teamId.includes('inr') ? 'Betjili India' : 'Superbaji Pakistan', ruleCode: `SOP-F1-0${10 + (i % rules.length)}`, title: rules[i % rules.length]!, severity: ['minor', 'major', 'critical'][i % 3]!, category: 'sop_violation', categoryLabel: 'SOP violation', reason: `Sample reason ${i}: the agent replied after 4 minutes.`, chatId: `c${i}`, seq: (i % 20) + 1, decision: i % 3 ? 'confirmed' : 'rejected', comment: i % 3 ? null : 'Not a mistake: the player was offline.', reviewer: 'QA Lead' };
  });
  return {
    range: { from: '2026-12-01', to: '2026-12-29' }, prev: { from: '2026-11-02', to: '2026-11-30' }, workspace, generatedAt: new Date().toISOString(),
    agents: agents.map(({ teamId: _t, ...a }) => a), teams,
    chats: days.flatMap((d) => agents.map((a, i) => ({ date: d, agentId: a.id, teamId: a.teamId, n: 18 + (i % 9) }))),
    prevChats: agents.map((a) => ({ agentId: a.id, teamId: a.teamId, n: 600 })), prevFindings: [], pending: agents.map((a) => ({ agentId: a.id, teamId: a.teamId, n: 60 })),
    findings, truncated: false,
  };
}

export function installDemoApi() {
  const { now, DEMO_AGENTS, DATA, chat } = demoData();
  let signedIn = true;
  if (location.pathname === '/' || location.pathname.endsWith('index.html')) history.replaceState(null, '', '/admin/settings');
  const real = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.origin);
    if (!url.pathname.startsWith('/api/')) return real(input, init);
    const path = url.pathname.slice(4);
    const method = (init?.method ?? 'GET').toUpperCase();
    await new Promise((r) => setTimeout(r, 120));
    if (method === 'POST' && path.endsWith('/notify/telegram/discover'))
      return json({
        webhook: false,
        chats: [
          { chatId: '-1003293157822', title: 'Mistake Reports INR', topics: [{ threadId: '6', name: 'Jeetway' }] },
          { chatId: '-1003760608059', title: 'Team B INR Monitoring Chat Review Report', topics: [{ threadId: '10', name: '' }, { threadId: '8', name: 'SBJ' }] },
          { chatId: '-1003374544688', title: 'Team B PKR Monitoring Chat Review Report', topics: [] },
        ],
      });
    if (path.startsWith('/sop/rules') && method === 'PUT' && path.endsWith('/currencies')) {
      const id = path.split('/')[3]!;
      const b = (init?.body ? JSON.parse(String(init.body)) : {}) as { currencies?: string[] };
      demoRuleCurrencies.set(id, (b.currencies ?? []).map((x) => x.toUpperCase()));
      return json({ ok: true, currencies: demoRuleCurrencies.get(id) });
    }
    // Sign out / in works in the preview (any password).
    if (path === '/auth/logout') {
      signedIn = false;
      return json({ ok: true });
    }
    if (path === '/auth/salt') return json({ salt: 'AAAAAAAAAAAAAAAAAAAAAA', iterations: 1000 });
    if (path === '/auth/login') {
      signedIn = true;
      return json(DATA['/auth/me']);
    }
    if (path === '/auth/me' && !signedIn) return json({ error: 'UNAUTHENTICATED' }, 401);
    if (method === 'POST' && path === '/chats/demo-chat/manual-findings') {
      // Preview: the mistake is shown in the chat as it would be (nothing is sent).
      const b = JSON.parse(String(init?.body ?? '{}')) as { subject: string; severity: string; messageSeq?: number; remark: string; screenshotUrl?: string };
      chat.findings.push({
        id: `m-${chat.findings.length}`, messageSeq: b.messageSeq ?? 0, ruleCode: 'MANUAL', sopDefined: false, category: 'other', severity: b.severity, findingType: 'confirmed', confidence: 1,
        matchedText: null, reason: b.remark, recommendedReply: null, evidence: {}, ruleSetVersion: 44, createdAt: new Date().toISOString(),
        human: { decision: 'confirmed', severity: null }, reviews: [{ id: 'r', decision: 'confirmed', newSeverity: null, newStatus: null, comment: null, overrideReason: null, reviewer: 'Owner (preview)', at: new Date().toISOString() }],
        screenshotUrl: b.screenshotUrl ?? null, notify: { state: 'sending', note: null, telegram: false, sheet: false, tg: null }, manual: { subject: b.subject, by: 'Owner (preview)' },
      });
      return json({ id: 'm' }, 201);
    }
    if (method !== 'GET') return json({ ok: true, preview: true });
    if (path in DATA) return json(DATA[path]);
    if (path === '/agents') return json({ agents: DEMO_AGENTS });
    if (path === '/teams')
      return json({
        presenceAt: now,
        presenceError: null,
        teams: [
          { id: 't1', name: 'CX', status: 'active', leaderUserId: null, leaderName: null, activeAgents: 14, icxTeamId: 'a', brand: null, workspace: 'INR', teamType: null, agentCount: 14, onlineNow: 3 },
          { id: 't2', name: 'India', status: 'active', leaderUserId: null, leaderName: null, activeAgents: 15, icxTeamId: 'b', brand: null, workspace: 'INR', teamType: null, agentCount: 15, onlineNow: 2 },
          { id: 't3', name: 'S10', status: 'active', leaderUserId: null, leaderName: null, activeAgents: 10, icxTeamId: 'c', brand: null, workspace: 'INR', teamType: null, agentCount: 10, onlineNow: 1 },
          { id: 't4', name: 'CX&MP&BJ', status: 'active', leaderUserId: null, leaderName: null, activeAgents: 20, icxTeamId: 'd', brand: null, workspace: 'PKR', teamType: null, agentCount: 20, onlineNow: 2 },
          { id: 't5', name: 'SBJ&KV&SB&HB&DP', status: 'active', leaderUserId: null, leaderName: null, activeAgents: 12, icxTeamId: 'e', brand: null, workspace: 'PKR', teamType: null, agentCount: 12, onlineNow: 1 },
          { id: 't6', name: 'JW', status: 'active', leaderUserId: null, leaderName: null, activeAgents: 7, icxTeamId: 'f', brand: null, workspace: 'PKR', teamType: null, agentCount: 7, onlineNow: 1 },
        ],
      });
    if (path === '/people') return json({ people: [] });
    if (path === '/reports') return json({ types: ['daily', 'agent', 'team', 'category', 'sop', 'critical', 'repeat', 'reading'].map((type) => ({ type, title: DEMO_TITLES[type] })) });
    if (path === '/reports/findings') return json(demoReportFindings(url.searchParams));
    if (/^\/reports\/(daily|agent|team|category|sop|critical|repeat)$/.test(path)) return json(demoReport(path.split('/')[2]!, url.searchParams));
    if (path === '/reports/qa-report') return json(demoQaReport(url.searchParams.get('workspace')));
    if (path === '/sop/documents')
      return json({ documents: [{ id: 'd1', code: 'F1', title: 'Live Chat SOP', category: null, updatedAt: '2026-12-20T02:00:00Z', activeVersionId: 'v1', activeVersionNo: 3, activeFileName: 'Live Chat SOP.xlsx', versionCount: 3, draftVersions: 0, approvedRules: 3, pendingRules: 0 }] });
    if (path === '/sop/rules') {
      const base = { versionId: 'v1', versionNo: 3, versionStatus: 'active', documentId: 'd1', documentCode: 'F1', documentTitle: 'Live Chat SOP', sopDefined: true, page: null, clauseId: null, definition: null, recommendedReply: null, status: 'approved', needsReconfirm: false, createdBy: null, approvedBy: null, approvedAt: null, updatedAt: '2026-12-20T02:00:00Z' };
      const rows = [
        { id: 'r1', ruleCode: 'SOP-F1-001', title: 'Send a greeting / welcome message', excerpt: 'Agents must send a greeting / welcome message to the player (in any reply, any language). It is a mistake only when the agent never greets the player.', section: 'Greeting and closing', category: 'sop_violation', severity: 'minor', ruleType: 'required_phrase' },
        { id: 'r2', ruleCode: 'SOP-F1-002', title: 'Ask "anything else?" before closing', excerpt: 'Before closing, the agent must ask if the player needs anything else.', section: 'Greeting and closing', category: 'sop_violation', severity: 'minor', ruleType: 'required_phrase' },
        { id: 'r3', ruleCode: 'SOP-F1-011', title: 'No rude language', excerpt: 'Agents must respect the customer and must never use rude language.', section: 'Communication', category: 'other', severity: 'critical', ruleType: 'forbidden_phrase' },
      ];
      return json({ rules: rows.map((r) => ({ ...base, ...r, currencies: demoRuleCurrencies.get(r.id) ?? [] })) });
    }
    if (path === '/reports/options') return json({ rules: [], categories: [], currencies: ['INR', 'PKR'] });
    if (path === '/reports/reading') {
      const days = ['2026-12-20', '2026-12-19', '2026-12-18', '2026-12-17', '2026-12-16', '2026-12-15'];
      const rows = days.map((date, i) => ({
        date, inIcx: [3723, 2501, 5754, 6118, 6781, 6624][i], icxAgent: [1668, 1071, 2507, 2653, 3024, 2851][i], icxBot: [2055, 1430, 3247, 3465, 3757, 3773][i],
        read: [2958, 4534, 4502, 4843, 5538, 5556][i], readAgent: [1734, 2545, 2485, 2619, 2986, 2850][i], readBot: [1224, 1989, 2017, 2224, 2552, 2706][i],
        waiting: [9, 241, 57, 0, 0, 0][i], failed: 0, missing: [0, 0, 0, 34, 38, 0][i], botNotSeen: [0, 0, 1230, 1241, 1205, 1067][i],
        result: ['Reading (today): 756 not read yet', 'Reading', 'Reading', '34 missing', '38 missing', 'Complete'][i],
      }));
      const cols = [['date', 'Date', 'text'], ['inIcx', 'In ICX', 'int'], ['icxAgent', 'ICX agent', 'int'], ['icxBot', 'ICX bot only', 'int'], ['read', 'Read', 'int'], ['readAgent', 'Read agent', 'int'], ['readBot', 'Read bot only', 'int'], ['waiting', 'Waiting', 'int'], ['failed', 'Failed', 'int'], ['missing', 'Missing (agent chats)', 'int'], ['botNotSeen', 'Bot only not read (not needed)', 'int'], ['result', 'Result', 'text']].map(([key, label, kind]) => ({ key, label, kind }));
      const sum = (k: string) => rows.reduce((n, r) => n + Number((r as Record<string, unknown>)[k] ?? 0), 0);
      return json({ type: 'reading', title: 'Reading check', range: { from: days[5], to: days[0] }, columns: cols, rows, totals: { inIcx: sum('inIcx'), icxAgent: sum('icxAgent'), icxBot: sum('icxBot'), read: sum('read'), readAgent: sum('readAgent'), readBot: sum('readBot'), missing: sum('missing'), botNotSeen: sum('botNotSeen') }, note: null, truncated: false, generatedAt: now, search: null });
    }
    if (path === '/reports/reading-agents')
      return json({
        date: url.searchParams.get('date'),
        total: 2619,
        agents: [
          ['INR', 'Aishu', 'Sivaraj Krishna Kumar', 'CX', 64], ['INR', 'Akhila', 'Manoharan Akilan', 'CX', 58], ['INR', 'Adrena Mikela', 'Adrena Mikela', 'India', 71],
          ['PKR', 'AD', 'Allaundi', 'CX&MP&BJ', 49], ['PKR', 'Aizal', 'Aizal Ahad', 'SBJ&KV&SB&HB&DP', 77], ['PKR', 'Yousuf Raza', null, 'CX&MP&BJ', 66],
        ].map(([currency, agent, realName, team, chats]) => ({ currency, agent, realName, code: null, team, chats, first: '2026-12-16T16:05:00Z', last: '2026-12-17T15:40:00Z' })),
      });
    return json({ error: 'PREVIEW' }, 404);
  };
}
