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
return { now, DEMO_AGENTS, DATA };
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

export function installDemoApi() {
  const { now, DEMO_AGENTS, DATA } = demoData();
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
    return json({ error: 'PREVIEW' }, 404);
  };
}
