import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { mustUser, requireAuth, requirePermission } from '../auth/middleware';
import { auditStatement } from '../lib/audit';
import { HttpError, body } from '../lib/http';
import { latestRuleSet } from '../qa/run';
import { DEFAULT_SUBJECTS, DEFAULT_TEMPLATE, subjectList, PLACEHOLDERS, TG_DEFAULTS, TG_KEYS, defaultSubject, loadSettings, sealedStmt, setStmt } from '../notify/settings';
import { Sheets, SheetsError, parseServiceAccountKey, sheetIdFrom } from '../notify/sheets';
import { Telegram, TelegramError } from '../notify/telegram';
import { enqueueStmt, mapHeader, processNotifications, renderMessage } from '../notify/sync';

/**
 * Notifications settings (Administration → Notifications): Telegram bot, Google service account,
 * the four destinations (currency × Internal / Outsource) with a topic per brand, message template,
 * rule → Sheet subject, and the log of what was sent.
 */
export const notifyRoutes = new Hono<AppEnv>();
notifyRoutes.use('*', requireAuth, requirePermission('integrations.manage'));

const MONTH_TABS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

notifyRoutes.get('/', async (c) => {
  const db = c.env.DB;
  const s = await loadSettings(db, c.env.PASSWORD_PEPPER);
  const meta = new Map(
    (await db.prepare(`SELECT key, value FROM notify_settings WHERE key IN ('tg_bot', 'google_email')`).all<{ key: string; value: string }>()).results.map((r) => [r.key, r.value]),
  );
  const [targets, topics, brands, subjects, recent, sheets, actions] = await db.batch([
    db.prepare(`SELECT id, workspace, team_type AS teamType, tg_chat_id AS tgChatId, sheet_id AS sheetId, sheet_enabled AS sheetEnabled, tags, template FROM notify_targets ORDER BY workspace, team_type`),
    db.prepare(`SELECT target_id AS targetId, brand, thread_id AS threadId FROM notify_topics ORDER BY brand`),
    // Brands seen in the last 30 days, per currency (the topics to set).
    db.prepare(
      `SELECT workspace, brand, COUNT(*) AS n FROM chat_sessions
        WHERE brand IS NOT NULL AND brand <> '' AND workspace IS NOT NULL AND conversation_date >= date('now', '-30 days')
        GROUP BY workspace, brand ORDER BY workspace, n DESC`,
    ),
    db.prepare(`SELECT rule_code AS ruleCode, subject FROM rule_subjects`),
    db.prepare(
      `SELECT p.finding_id AS findingId, p.session_id AS chatId, p.state, p.note, p.tg_state AS tgState, p.tg_by AS tgBy, p.tg_username AS tgUsername, p.tg_at AS tgAt, p.tg_reason AS tgReason, p.next_at AS nextAt, p.attempts, p.updated_at AS updatedAt,
              p.tg_message_id AS tg, p.sheet_row AS sheetRow, p.sheet_tab AS sheetTab, p.target_id AS targetId,
              f.rule_code AS ruleCode, f.message_seq AS seq, COALESCE(NULLIF(a.real_name, ''), a.name) AS agent, s.brand, s.conversation_date AS date,
              mf.subject AS manualSubject
         FROM finding_posts p JOIN qa_findings f ON f.id = p.finding_id JOIN chat_sessions s ON s.id = f.session_id JOIN agents a ON a.id = s.agent_id
         LEFT JOIN manual_findings mf ON mf.finding_id = f.id
        ORDER BY p.updated_at DESC LIMIT 50`,
    ),
    db.prepare(`SELECT target_id AS targetId, year, sheet_id AS sheetId FROM notify_sheets ORDER BY year`),
    // Latest button presses (who / when / why) of the listed notifications.
    db.prepare(
      `SELECT finding_id AS findingId, action, by_name AS byName, by_username AS byUsername, reason, at FROM tg_actions
        WHERE finding_id IN (SELECT finding_id FROM finding_posts ORDER BY updated_at DESC LIMIT 50) ORDER BY at`,
    ),
  ]);
  const rules = (await latestRuleSet(db))?.rules ?? [];
  const chosen = new Map((subjects!.results as { ruleCode: string; subject: string }[]).map((r) => [r.ruleCode, r.subject]));
  const brandsBy: Record<string, string[]> = {};
  for (const r of brands!.results as { workspace: string; brand: string }[]) (brandsBy[r.workspace] ??= []).push(r.brand);
  return c.json({
    enabled: s.enabled,
    telegram: { set: !!s.tgToken, bot: meta.get('tg_bot') ?? null },
    google: { set: !!s.googleKey, email: s.googleKey?.client_email ?? meta.get('google_email') ?? null },
    template: s.template,
    defaultTemplate: DEFAULT_TEMPLATE,
    placeholders: PLACEHOLDERS,
    tg: { settings: s.tg, defaults: TG_DEFAULTS, connected: s.tgConnected },
    targets: (targets!.results as { id: string; sheetEnabled: number }[]).map((t) => ({
      ...t,
      sheetEnabled: t.sheetEnabled === 1,
      sheets: (sheets!.results as { targetId: string; year: number; sheetId: string }[]).filter((x) => x.targetId === t.id).map(({ year, sheetId }) => ({ year, sheetId })),
      topics: (topics!.results as { targetId: string; brand: string; threadId: string }[]).filter((x) => x.targetId === t.id).map(({ brand, threadId }) => ({ brand, threadId })),
    })),
    brands: brandsBy,
    subjects: await subjectList(db),
    defaultSubjects: DEFAULT_SUBJECTS,
    rules: rules
      .filter((r) => r.sopDefined !== false)
      .map((r) => ({ code: r.ruleCode, title: r.title, subject: chosen.get(r.ruleCode) ?? null, suggested: defaultSubject(r.title, r.category) }))
      .sort((a, b) => a.code.localeCompare(b.code)),
    recent: (recent!.results as Record<string, unknown>[]).map((r) => ({
      ...r,
      actions: (actions!.results as { findingId: string }[]).filter((a) => a.findingId === r.findingId),
      ruleTitle: r.manualSubject ? `${String(r.manualSubject)} (added by hand)` : (rules.find((x) => x.ruleCode === r.ruleCode)?.title ?? r.ruleCode),
      state: r.nextAt ? 'sending' : r.state,
      telegram: !!r.tg,
      sheet: !!r.sheetRow,
    })),
  });
});

notifyRoutes.put('/enabled', async (c) => {
  const { enabled } = await body(c, z.object({ enabled: z.boolean() }));
  await c.env.DB.batch([setStmt(c.env.DB, 'enabled', enabled ? '1' : '0'), auditStatement(c, 'notify.enabled', 'settings', 'notify', { enabled })]);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ Telegram
notifyRoutes.put('/telegram', async (c) => {
  const { token } = await body(c, z.object({ token: z.string().trim().regex(/^\d{5,}:[A-Za-z0-9_-]{30,}$/, 'not a bot token') }));
  let bot: { username: string };
  try {
    bot = await new Telegram(token).getMe();
  } catch (e) {
    throw new HttpError(422, 'TELEGRAM_TOKEN_INVALID', (e as Error).message);
  }
  await c.env.DB.batch([
    await sealedStmt(c.env.DB, c.env.PASSWORD_PEPPER, 'tg_token', { token }),
    setStmt(c.env.DB, 'tg_bot', bot.username),
    auditStatement(c, 'notify.telegram_set', 'settings', 'notify', { bot: bot.username }),
  ]);
  return c.json({ bot: bot.username });
});

notifyRoutes.delete('/telegram', async (c) => {
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM notify_settings WHERE key IN ('tg_token', 'tg_bot')`),
    auditStatement(c, 'notify.telegram_removed', 'settings', 'notify', {}),
  ]);
  return c.json({ ok: true });
});

/** Groups and topics the bot has seen (only when the bot has no webhook). */
notifyRoutes.post('/telegram/discover', async (c) => {
  const s = await loadSettings(c.env.DB, c.env.PASSWORD_PEPPER);
  if (!s.tgToken) throw new HttpError(422, 'TELEGRAM_NOT_SET');
  if (s.tgConnected) {
    // The bot receives updates itself: list what it has seen.
    const { results } = await c.env.DB.prepare(`SELECT chat_id, thread_id, title, topic FROM tg_seen ORDER BY title, thread_id`).all<{
      chat_id: string;
      thread_id: string;
      title: string | null;
      topic: string | null;
    }>();
    const chats = new Map<string, { chatId: string; title: string; type: string; forum: boolean; topics: { threadId: string; name: string }[] }>();
    for (const r of results) {
      const e = chats.get(r.chat_id) ?? { chatId: r.chat_id, title: r.title ?? r.chat_id, type: 'group', forum: false, topics: [] };
      chats.set(r.chat_id, e);
      if (r.thread_id) {
        e.forum = true;
        e.topics.push({ threadId: r.thread_id, name: r.topic ?? '' });
      }
    }
    return c.json({ webhook: false, chats: [...chats.values()] });
  }
  const tg = new Telegram(s.tgToken);
  try {
    const hook = await tg.getWebhookInfo();
    if (hook.url) return c.json({ webhook: true, chats: [] });
    const updates = await tg.getUpdates();
    const chats = new Map<string, { chatId: string; title: string; type: string; forum: boolean; topics: Map<string, string> }>();
    for (const u of updates) {
      const m = u.message ?? u.channel_post;
      const chat = m?.chat ?? u.my_chat_member?.chat;
      if (!chat || chat.type === 'private') continue;
      const id = String(chat.id);
      const e = chats.get(id) ?? { chatId: id, title: chat.title ?? id, type: chat.type, forum: !!chat.is_forum, topics: new Map() };
      chats.set(id, e);
      if (m?.message_thread_id && (m.is_topic_message || m.forum_topic_created)) {
        const name = m.forum_topic_created?.name ?? m.reply_to_message?.forum_topic_created?.name ?? e.topics.get(String(m.message_thread_id)) ?? '';
        e.topics.set(String(m.message_thread_id), name);
      }
    }
    return c.json({
      webhook: false,
      chats: [...chats.values()].map((x) => ({ ...x, topics: [...x.topics.entries()].map(([threadId, name]) => ({ threadId, name })) })),
    });
  } catch (e) {
    throw new HttpError(422, 'TELEGRAM_FAILED', (e as Error).message);
  }
});

// ------------------------------------------------------------------ Google
notifyRoutes.put('/google', async (c) => {
  const { key } = await body(c, z.object({ key: z.string().max(10_000) }));
  let parsed;
  try {
    parsed = parseServiceAccountKey(key);
  } catch (e) {
    throw new HttpError(422, 'GOOGLE_KEY_INVALID', (e as Error).message);
  }
  await c.env.DB.batch([
    await sealedStmt(c.env.DB, c.env.PASSWORD_PEPPER, 'google_key', parsed),
    setStmt(c.env.DB, 'google_email', parsed.client_email),
    auditStatement(c, 'notify.google_set', 'settings', 'notify', { email: parsed.client_email }),
  ]);
  return c.json({ email: parsed.client_email });
});

notifyRoutes.delete('/google', async (c) => {
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM notify_settings WHERE key IN ('google_key', 'google_email')`),
    auditStatement(c, 'notify.google_removed', 'settings', 'notify', {}),
  ]);
  return c.json({ ok: true });
});

// ------------------------------------------------------------------ destinations
const targetInput = z.object({
  tgChatId: z.string().trim().regex(/^-?\d{5,20}$/, 'a Telegram group ID looks like -1001234567890').or(z.literal('')).optional(),
  sheet: z.string().trim().max(300).optional(),
  sheetEnabled: z.boolean().optional(),
  /** People tagged in this group's messages ({tags}), e.g. "@name1 @name2". */
  tags: z.string().trim().max(500).optional(),
  /** Google Sheet of each year (rows go to the Sheet of the chat's year). */
  sheets: z.array(z.object({ year: z.number().int().min(2020).max(2100), sheet: z.string().trim().max(300) })).max(20).optional(),
  /** This group's own message; empty = the default message. */
  template: z.string().max(3000).optional(),
  topics: z.array(z.object({ brand: z.string().trim().min(1).max(100), threadId: z.string().trim().regex(/^\d{1,12}$/, 'a topic ID is a number') })).max(100).optional(),
});

notifyRoutes.put('/targets/:id', async (c) => {
  const id = c.req.param('id');
  const input = await body(c, targetInput);
  const t = await c.env.DB.prepare(`SELECT id FROM notify_targets WHERE id = ?1`).bind(id).first();
  if (!t) throw new HttpError(404, 'TARGET_NOT_FOUND');
  let sheetId: string | null | undefined;
  if (input.sheet !== undefined) {
    sheetId = input.sheet ? sheetIdFrom(input.sheet) : null;
    if (input.sheet && !sheetId) throw new HttpError(422, 'SHEET_LINK_INVALID');
  }
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `UPDATE notify_targets SET tg_chat_id = CASE WHEN ?2 = 1 THEN ?3 ELSE tg_chat_id END, sheet_id = CASE WHEN ?4 = 1 THEN ?5 ELSE sheet_id END,
              sheet_enabled = COALESCE(?6, sheet_enabled), updated_at = ?7, tags = CASE WHEN ?8 = 1 THEN ?9 ELSE tags END, template = CASE WHEN ?10 = 1 THEN ?11 ELSE template END WHERE id = ?1`,
    ).bind(
      id,
      input.tgChatId !== undefined ? 1 : 0,
      input.tgChatId || null,
      sheetId !== undefined ? 1 : 0,
      sheetId ?? null,
      input.sheetEnabled === undefined ? null : input.sheetEnabled ? 1 : 0,
      new Date().toISOString(),
      input.tags !== undefined ? 1 : 0,
      input.tags || null,
      input.template !== undefined ? 1 : 0,
      input.template?.trim() || null,
    ),
  ];
  if (input.sheets) {
    stmts.push(c.env.DB.prepare(`DELETE FROM notify_sheets WHERE target_id = ?1`).bind(id));
    const years = new Set<number>();
    for (const x of input.sheets) {
      if (!x.sheet || years.has(x.year)) continue;
      const sid = sheetIdFrom(x.sheet);
      if (!sid) throw new HttpError(422, 'SHEET_LINK_INVALID', `${x.year}`);
      years.add(x.year);
      stmts.push(c.env.DB.prepare(`INSERT INTO notify_sheets (target_id, year, sheet_id) VALUES (?1, ?2, ?3)`).bind(id, x.year, sid));
    }
  }
  if (input.topics) {
    stmts.push(c.env.DB.prepare(`DELETE FROM notify_topics WHERE target_id = ?1`).bind(id));
    const seen = new Set<string>();
    for (const tp of input.topics) {
      if (seen.has(tp.brand.toLowerCase())) continue;
      seen.add(tp.brand.toLowerCase());
      stmts.push(c.env.DB.prepare(`INSERT INTO notify_topics (target_id, brand, thread_id) VALUES (?1, ?2, ?3)`).bind(id, tp.brand, tp.threadId));
    }
  }
  stmts.push(auditStatement(c, 'notify.target_updated', 'notify_target', id, { ...input, sheet: sheetId }));
  await c.env.DB.batch(stmts);
  // Sheet switched on (or its Sheets changed): mistakes this group already sent without a Sheet row
  // (last 60 days) are written now. Each is found again by its note, so nothing is written twice.
  let backfill = 0;
  const now = await c.env.DB.prepare(`SELECT sheet_enabled FROM notify_targets WHERE id = ?1`).bind(id).first<{ sheet_enabled: number }>();
  if (now?.sheet_enabled && (input.sheetEnabled || input.sheets)) {
    const since = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const r = await c.env.DB.prepare(
      `UPDATE finding_posts SET next_at = ?2, attempts = 0
        WHERE target_id = ?1 AND state = 'posted' AND sheet_row IS NULL AND next_at = 0 AND updated_at >= ?3`,
    )
      .bind(id, Date.now(), since)
      .run();
    backfill = r.meta.changes ?? 0;
  }
  return c.json({ ok: true, sheetId, backfill });
});

/** Sends a test message (to the group, and to each brand topic when asked) and checks the Sheet. */
notifyRoutes.post('/targets/:id/test', async (c) => {
  const id = c.req.param('id');
  const { topics: allTopics } = await body(c, z.object({ topics: z.boolean().optional() }));
  const db = c.env.DB;
  const s = await loadSettings(db, c.env.PASSWORD_PEPPER);
  const t = await db
    .prepare(`SELECT id, workspace, team_type, tg_chat_id, sheet_id, sheet_enabled FROM notify_targets WHERE id = ?1`)
    .bind(id)
    .first<{ id: string; workspace: string; team_type: string; tg_chat_id: string | null; sheet_id: string | null; sheet_enabled: number }>();
  if (!t) throw new HttpError(404, 'TARGET_NOT_FOUND');
  const user = mustUser(c.get('user'));
  const out: { telegram: string[]; sheet: string[]; ok: boolean } = { telegram: [], sheet: [], ok: true };
  const label = `${t.workspace} ${t.team_type === 'internal' ? 'Internal' : 'Outsource'}`;
  if (!s.tgToken) out.telegram.push('No bot token yet.');
  else if (!t.tg_chat_id) out.telegram.push('No group ID yet.');
  else {
    const tg = new Telegram(s.tgToken);
    const send = async (thread: string | null, where: string) => {
      try {
        await tg.sendMessage(t.tg_chat_id!, thread, `✅ <b>Test</b> from the QA system: mistakes of <b>${label}</b>${thread ? ` · ${where}` : ''} come here. (${user.name})`);
        out.telegram.push(`Sent to ${where}.`);
      } catch (e) {
        out.ok = false;
        out.telegram.push(`${where}: ${(e as TelegramError).message}`);
      }
    };
    await send(null, 'the group');
    if (allTopics) {
      const { results } = await db.prepare(`SELECT brand, thread_id FROM notify_topics WHERE target_id = ?1`).bind(id).all<{ brand: string; thread_id: string }>();
      for (const r of results) await send(r.thread_id, `topic of ${r.brand}`);
    }
  }
  if (t.sheet_enabled) {
    if (!s.googleKey) out.sheet.push('No Google key yet.');
    else {
      const year = new Date(Date.now() + 8 * 3_600_000).getUTCFullYear();
      const ys = await db.prepare(`SELECT sheet_id FROM notify_sheets WHERE target_id = ?1 AND year = ?2`).bind(id, year).first<{ sheet_id: string }>();
      t.sheet_id = ys?.sheet_id ?? null;
    }
    if (!s.googleKey || t.sheet_enabled !== 1) {
      /* said above */
    } else if (!t.sheet_id) out.sheet.push(`No Sheet for ${new Date(Date.now() + 8 * 3_600_000).getUTCFullYear()} yet.`);
    else {
      try {
        const sh = new Sheets(s.googleKey);
        const info = await sh.info(t.sheet_id);
        out.sheet.push(`Opened "${info.title}".`);
        const tab = MONTH_TABS[new Date(Date.now() + 8 * 3_600_000).getUTCMonth()]!;
        if (!info.tabs.has(tab)) {
          out.ok = false;
          out.sheet.push(`No tab "${tab}" (one tab per month: Jan … Dec).`);
        } else {
          const header = (await sh.values(t.sheet_id, `'${tab}'!A1:Z1`))[0] ?? [];
          const { cols } = mapHeader(header);
          const names: Record<string, string> = {
            date: 'Date',
            name: 'CS Name',
            subject: 'Subject',
            chat: 'Chat link',
            screenshot: 'Screenshot',
            chatShot: 'Chat link + screenshot',
            remark: 'Remark',
            brand: 'Brand',
            pic: 'PIC',
          };
          out.sheet.push(`Tab "${tab}" columns: ${header.slice(0, cols.length).map((h, i) => `${String(h).trim()} → ${cols[i] ? names[cols[i]!] : 'left empty'}`).join(', ')}.`);
        }
      } catch (e) {
        out.ok = false;
        out.sheet.push((e as SheetsError).message);
      }
    }
  } else out.sheet.push('Writing to the Sheet is off for this team type.');
  return c.json(out);
});

// ------------------------------------------------------------------ message and subjects
notifyRoutes.put('/template', async (c) => {
  const { template } = await body(c, z.object({ template: z.string().max(3000) }));
  const t = template.trim() || DEFAULT_TEMPLATE;
  await c.env.DB.batch([setStmt(c.env.DB, 'template', t), auditStatement(c, 'notify.template', 'settings', 'notify', {})]);
  return c.json({ template: t });
});

/** Sends the template with example values to a group (to see how it looks). */
notifyRoutes.post('/template/preview', async (c) => {
  const { template, targetId } = await body(c, z.object({ template: z.string().max(3000), targetId: z.string().max(40) }));
  const s = await loadSettings(c.env.DB, c.env.PASSWORD_PEPPER);
  const t = await c.env.DB.prepare(`SELECT tg_chat_id, tags FROM notify_targets WHERE id = ?1`).bind(targetId).first<{ tg_chat_id: string | null; tags: string | null }>();
  if (!s.tgToken || !t?.tg_chat_id) throw new HttpError(422, 'TELEGRAM_NOT_SET');
  try {
    await new Telegram(s.tgToken).sendMessage(t.tg_chat_id, null, renderMessage(template.trim() || DEFAULT_TEMPLATE, { ...EXAMPLE, tags: t.tags ?? '' }));
  } catch (e) {
    throw new HttpError(422, 'TELEGRAM_FAILED', (e as Error).message);
  }
  return c.json({ ok: true });
});

const EXAMPLE: Record<string, string> = {
  tags: '@reviewer1 @reviewer2',
  severity: 'Minor',
  date: '17-12-2026',
  agent: 'Example Agent',
  icx_name: 'Example',
  team: 'CX',
  team_type: 'Internal',
  currency: 'INR',
  brand: 'Crickex',
  subject: 'Late Reply',
  rule: 'Later replies within 3 minutes',
  rule_code: 'SOP-F1-008',
  remark: 'Reply took 4 min 10 s; the limit is 3 min.',
  chat_link: 'https://cs002.icxglobal.ai/…',
  qa_link: 'https://csteam-qa.pages.dev/monitoring/…',
  screenshot: 'https://prnt.sc/example',
  pic: 'Reviewer',
};

/** The mistake list: the Sheet's Subject choices, used for rules and for mistakes added by hand. */
notifyRoutes.put('/subject-list', async (c) => {
  const { subjects } = await body(c, z.object({ subjects: z.array(z.string().trim().min(1).max(60)).min(1).max(40) }));
  const seen = new Set<string>();
  const list = subjects.filter((x) => !seen.has(x.toLowerCase()) && !!seen.add(x.toLowerCase()));
  await c.env.DB.batch([setStmt(c.env.DB, 'subjects', JSON.stringify(list)), auditStatement(c, 'notify.subject_list', 'settings', 'notify', { subjects: list })]);
  return c.json({ subjects: list });
});

notifyRoutes.put('/subjects', async (c) => {
  const { ruleCode, subject } = await body(c, z.object({ ruleCode: z.string().max(60), subject: z.string().trim().max(60) }));
  await c.env.DB.batch([
    subject
      ? c.env.DB.prepare(
          `INSERT INTO rule_subjects (rule_code, subject, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(rule_code) DO UPDATE SET subject = excluded.subject, updated_at = excluded.updated_at`,
        ).bind(ruleCode, subject, new Date().toISOString())
      : c.env.DB.prepare(`DELETE FROM rule_subjects WHERE rule_code = ?1`).bind(ruleCode),
    auditStatement(c, 'notify.subject', 'sop_rule', ruleCode, { subject }),
  ]);
  return c.json({ ok: true });
});

/** Try a finding again now (after fixing a setting). */
notifyRoutes.post('/retry/:findingId', async (c) => {
  const id = c.req.param('findingId');
  const p = await c.env.DB.prepare(`SELECT session_id FROM finding_posts WHERE finding_id = ?1`).bind(id).first<{ session_id: string }>();
  if (!p) throw new HttpError(404, 'NOT_FOUND');
  await c.env.DB.batch([enqueueStmt(c.env.DB, id, p.session_id)]);
  const r = await processNotifications(c.env, { limit: 3 });
  return c.json(r);
});

// ------------------------------------------------------------------ Telegram buttons
const tgInput = z.object(
  Object.fromEntries(TG_KEYS.map((k) => [k, z.string().max(600).optional()])) as Record<(typeof TG_KEYS)[number], z.ZodOptional<z.ZodString>>,
);

notifyRoutes.put('/tg', async (c) => {
  const input = await body(c, tgInput);
  const stmts: D1PreparedStatement[] = [];
  for (const k of TG_KEYS) {
    const v = input[k];
    if (v === undefined) continue;
    if (k === 'reminder_days' && !/^\d{1,3}$/.test(v.trim())) throw new HttpError(422, 'VALIDATION_FAILED', 'reminder days: a number of days');
    if (k === 'tz') {
      try {
        new Intl.DateTimeFormat('en', { timeZone: v.trim() });
      } catch {
        throw new HttpError(422, 'VALIDATION_FAILED', 'unknown time zone');
      }
    }
    if ((k === 'tg_buttons' || k === 'tg_reminder') && v !== '0' && v !== '1') throw new HttpError(422, 'VALIDATION_FAILED', k);
    if ((k === 'btn_confirm' || k === 'btn_withdraw' || k === 'btn_yes' || k === 'btn_no') && !v.trim()) throw new HttpError(422, 'VALIDATION_FAILED', 'a button needs a text');
    stmts.push(v.trim() ? setStmt(c.env.DB, `tg.${k}`, k.startsWith('btn') || k === 'tz' || k === 'reminder_days' ? v.trim() : v) : c.env.DB.prepare(`DELETE FROM notify_settings WHERE key = ?1`).bind(`tg.${k}`));
  }
  stmts.push(auditStatement(c, 'notify.tg_settings', 'settings', 'notify', { keys: Object.keys(input) }));
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

/** Lets the bot receive button presses: Telegram sends them to this site (webhook with a secret). */
notifyRoutes.post('/telegram/connect', async (c) => {
  const s = await loadSettings(c.env.DB, c.env.PASSWORD_PEPPER);
  if (!s.tgToken) throw new HttpError(422, 'TELEGRAM_NOT_SET');
  const secret = Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, '0')).join('');
  const url = `${new URL(c.req.url).origin}/api/tg/webhook`;
  // Saved first, so the first update already finds the secret.
  await c.env.DB.batch([
    await sealedStmt(c.env.DB, c.env.PASSWORD_PEPPER, 'tg_secret', { secret }),
    setStmt(c.env.DB, 'tg_connected', '1'),
    setStmt(c.env.DB, 'origin', new URL(c.req.url).origin),
  ]);
  try {
    await new Telegram(s.tgToken).setWebhook(url, secret);
  } catch (e) {
    await c.env.DB.batch([setStmt(c.env.DB, 'tg_connected', '0')]);
    throw new HttpError(422, 'TELEGRAM_FAILED', (e as Error).message);
  }
  await c.env.DB.batch([auditStatement(c, 'notify.telegram_connected', 'settings', 'notify', { url })]);
  return c.json({ ok: true, url });
});

notifyRoutes.post('/telegram/disconnect', async (c) => {
  const s = await loadSettings(c.env.DB, c.env.PASSWORD_PEPPER);
  if (s.tgToken) await new Telegram(s.tgToken).deleteWebhook().catch(() => undefined);
  await c.env.DB.batch([setStmt(c.env.DB, 'tg_connected', '0'), auditStatement(c, 'notify.telegram_disconnected', 'settings', 'notify', {})]);
  return c.json({ ok: true });
});
