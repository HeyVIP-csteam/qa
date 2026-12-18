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
const now = new Date().toISOString();
const day = now.slice(0, 10);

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
    errors: [],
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

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

export function installDemoApi() {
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
    return json({ error: 'PREVIEW' }, 404);
  };
}
