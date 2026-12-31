/**
 * Keeps the Telegram message and the Google Sheet row of a finding in step with its review:
 * - latest decision "confirmed" → posted (sent once, then edited for a new severity or screenshot);
 * - otherwise, after it was posted → the message is marked WITHDRAWN and the Sheet row removed.
 * Work is queued in finding_posts (next_at) by a review, done at once in the background and retried
 * by the trigger every minute (1, 5, 15, 60 minutes … then it stops and shows the error in Notifications).
 */
import type { Env } from '../env';
import { icxChatLink } from '../icx/config';
import { defaultSubject, fill, loadSettings, zoned, type NotifySettings } from './settings';
import { Sheets, SheetsError } from './sheets';
import { Telegram, TelegramError, escHtml, type FetchFn, type Keyboard } from './telegram';

const BACKOFF_MIN = [1, 5, 15, 60, 180, 360];
const MAX_ATTEMPTS = 8;
const MONTH_TABS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SEV: Record<string, string> = { critical: 'Critical', major: 'Major', minor: 'Minor', opportunity_for_improvement: 'Opportunity' };

/** Queue a finding for (re)sync: a review or screenshot changed it. onlyIfPosted: nothing to do unless it was sent before. */
export function enqueueStmt(db: D1Database, findingId: string, sessionId: string, onlyIfPosted = false, now = Date.now()): D1PreparedStatement {
  if (onlyIfPosted)
    return db
      .prepare(`UPDATE finding_posts SET next_at = ?2, attempts = 0, updated_at = ?3 WHERE finding_id = ?1`)
      .bind(findingId, now, new Date(now).toISOString());
  return db
    .prepare(
      `INSERT INTO finding_posts (finding_id, session_id, next_at, attempts, updated_at) VALUES (?1, ?2, ?3, 0, ?4)
       ON CONFLICT(finding_id) DO UPDATE SET next_at = excluded.next_at, attempts = 0, updated_at = excluded.updated_at`,
    )
    .bind(findingId, sessionId, now, new Date(now).toISOString());
}

interface Post {
  finding_id: string;
  session_id: string | null;
  target_id: string | null;
  state: string;
  tg_chat_id: string | null;
  tg_thread_id: string | null;
  tg_message_id: string | null;
  sheet_id: string | null;
  sheet_tab: string | null;
  sheet_row: number | null;
  attempts: number;
  tg_state: 'waiting' | 'confirmed' | 'withdrawn' | null;
  tg_by: string | null;
  tg_username: string | null;
  tg_at: number | null;
  tg_reason: string | null;
}

interface Detail {
  id: string;
  sessionId: string;
  ruleCode: string;
  severity: string;
  reason: string;
  seq: number;
  externalChatId: string;
  workspace: string | null;
  brand: string | null;
  date: string;
  icxTeamId: string | null;
  agentName: string;
  realName: string | null;
  agentCode: string;
  teamName: string | null;
  teamType: 'internal' | 'outsource' | null;
  teamWorkspace: string | null;
  category: string;
  decision: 'confirmed' | 'rejected' | null;
  decidedBy: string | null;
  decisionComment: string | null;
  confirmedBy: string | null;
  confirmComment: string | null;
  humanSeverity: string | null;
  screenshot: string | null;
  ruleTitle: string | null;
  subject: string | null;
}

async function loadDetail(db: D1Database, findingId: string): Promise<Detail | null> {
  return db
    .prepare(
      `SELECT f.id, f.session_id AS sessionId, f.rule_code AS ruleCode, f.severity, f.reason, f.message_seq AS seq, f.category,
              s.external_chat_id AS externalChatId, s.workspace, s.brand, s.conversation_date AS date, s.icx_team_id AS icxTeamId,
              a.name AS agentName, a.real_name AS realName, a.agent_code AS agentCode,
              t.name AS teamName, a.agent_type AS teamType, t.workspace AS teamWorkspace,
              d.decision, du.name AS decidedBy, d.comment AS decisionComment,
              (SELECT u.name FROM qa_reviews r JOIN users u ON u.id = r.reviewer_id WHERE r.finding_id = f.id AND r.decision = 'confirmed' ORDER BY r.created_at DESC LIMIT 1) AS confirmedBy,
              (SELECT r.comment FROM qa_reviews r WHERE r.finding_id = f.id AND r.decision = 'confirmed' ORDER BY r.created_at DESC LIMIT 1) AS confirmComment,
              (SELECT r.new_severity FROM qa_reviews r WHERE r.finding_id = f.id AND r.decision = 'severity_changed' ORDER BY r.created_at DESC LIMIT 1) AS humanSeverity,
              sc.url AS screenshot,
              COALESCE((SELECT title FROM sop_rules WHERE rule_code = f.rule_code ORDER BY created_at DESC LIMIT 1), mf.subject) AS ruleTitle,
              COALESCE(mf.subject, rs.subject) AS subject
         FROM qa_findings f
         JOIN chat_sessions s ON s.id = f.session_id
         JOIN agents a ON a.id = s.agent_id
         LEFT JOIN teams t ON t.id = COALESCE(s.team_id, a.team_id)
         LEFT JOIN qa_reviews d ON d.id = (SELECT r.id FROM qa_reviews r WHERE r.finding_id = f.id AND r.decision IN ('confirmed','rejected') ORDER BY r.created_at DESC, r.id DESC LIMIT 1)
         LEFT JOIN users du ON du.id = d.reviewer_id
         LEFT JOIN finding_screenshots sc ON sc.finding_id = f.id
         LEFT JOIN rule_subjects rs ON rs.rule_code = f.rule_code
         LEFT JOIN manual_findings mf ON mf.finding_id = f.id
        WHERE f.id = ?1`,
    )
    .bind(findingId)
    .first<Detail>();
}

/** Everything a message or Sheet row shows. */
export async function fieldsOf(db: D1Database, d: Detail, origin: string | null): Promise<Record<string, string>> {
  const title = d.ruleTitle ?? d.ruleCode;
  const remark = [d.reason, d.confirmComment ? `Note: ${d.confirmComment}` : ''].filter(Boolean).join('\n');
  return {
    severity: SEV[d.humanSeverity ?? d.severity] ?? d.severity,
    date: `${d.date.slice(8, 10)}-${d.date.slice(5, 7)}-${d.date.slice(0, 4)}`,
    date_iso: d.date,
    agent: d.realName?.trim() || d.agentName,
    icx_name: d.agentName,
    team: d.teamName ?? '—',
    team_type: d.teamType === 'internal' ? 'Internal' : d.teamType === 'outsource' ? 'Outsource' : '',
    currency: d.teamWorkspace ?? d.workspace ?? '',
    brand: d.brand ?? '—',
    subject: d.subject ?? defaultSubject(title, d.category),
    rule: title,
    rule_code: d.ruleCode,
    remark,
    chat_link: await icxChatLink(db, d.externalChatId, d.workspace, d.agentCode, d.icxTeamId),
    qa_link: origin ? `${origin}/monitoring/${encodeURIComponent(d.sessionId)}?seq=${d.seq}` : '',
    screenshot: d.screenshot ?? '',
    pic: d.confirmedBy ?? '',
  };
}

/** Confirm / Withdraw buttons under a message waiting for the group's check. */
export function buttons(s: NotifySettings, findingId: string): Keyboard {
  return [[{ text: s.tg.btn_confirm, callback_data: `c:${findingId}` }, { text: s.tg.btn_withdraw, callback_data: `w:${findingId}` }]];
}
/** The message shows buttons while it waits for the group (buttons on and the bot receiving presses). */
const wantsButtons = (s: NotifySettings, post: Post) => s.tg.tg_buttons === '1' && s.tgConnected && (post.tg_state ?? 'waiting') === 'waiting';

/** "Confirmed on TG by …" for the Sheet remark. */
function tgRemark(s: NotifySettings, post: Post): string {
  if (post.tg_state !== 'confirmed' || !post.tg_at) return '';
  const z = zoned(post.tg_at, s.tg.tz);
  return fill(s.tg.remark_confirmed, { name: whoText(post.tg_by, post.tg_username), date: z.date, time: z.time, tz: s.tg.tz_label });
}
export const whoText = (name: string | null, username: string | null) => [name, username ? `(@${username})` : ''].filter(Boolean).join(' ') || 'someone';

export function renderMessage(template: string, v: Record<string, string>): string {
  const html = template.replace(/\{([a-z_]+)\}/g, (m, k: string) => (k in v ? escHtml(v[k] || (k === 'tags' ? '' : '—')) : m));
  return html.length > 4000 ? `${html.slice(0, 3990)}…` : html;
}

function withdrawnMessage(posted: string, by: string | null, why: string | null): string {
  const plain = posted.replace(/<[^>]+>/g, '');
  const head = `<b>❌ WITHDRAWN</b>${by ? ` · rejected by ${escHtml(by)}` : ''}${why ? `: ${escHtml(why)}` : ''}`;
  const out = `${head}\n<s>${plain}</s>`;
  return out.length > 4000 ? `${out.slice(0, 3990)}</s>…` : out;
}

// ------------------------------------------------------------------ Sheet columns
type Field = 'date' | 'name' | 'subject' | 'chat' | 'screenshot' | 'chatShot' | 'remark' | 'brand' | 'pic';
/** Header row → which column gets what. Stops at the first empty header (the monthly totals start after it). */
export function mapHeader(header: string[]): { cols: (Field | null)[]; last: number } {
  const cols: (Field | null)[] = [];
  const h = header.map((x) => String(x ?? '').trim().toLowerCase());
  const end = h.findIndex((x) => !x);
  const used = end < 0 ? h : h.slice(0, end);
  const plainChat = used.some((x) => /chat ?id/.test(x) && !/screenshot/.test(x));
  for (const x of used) {
    let f: Field | null = null;
    if (x === 'date' || x.startsWith('date')) f = 'date';
    else if (/(cs|agent|employee) ?name|^name$/.test(x)) f = 'name';
    else if (x.startsWith('subject') || x.startsWith('mistake type')) f = 'subject';
    else if (/chat ?id/.test(x) && /screenshot/.test(x)) f = plainChat ? 'screenshot' : 'chatShot';
    else if (/chat ?id|chat link/.test(x)) f = 'chat';
    else if (/screenshot/.test(x)) f = 'screenshot';
    else if (/remark|detail/.test(x)) f = 'remark';
    else if (/brand/.test(x)) f = 'brand';
    else if (x === 'pic' || /checked by|reviewer/.test(x)) f = 'pic';
    cols.push(f);
  }
  return { cols, last: used.length - 1 };
}

const text = (s: string) => (/^[=+\-@]/.test(s) ? `'${s}` : s);
function rowValues(cols: (Field | null)[], v: Record<string, string>): string[] {
  return cols.map((f) => {
    switch (f) {
      case 'date':
        return v.date_iso!;
      case 'name':
        return text(v.agent!);
      case 'subject':
        return text(v.subject!);
      case 'chat':
        return v.chat_link!;
      case 'screenshot':
        return v.screenshot!;
      case 'chatShot':
        return [v.chat_link, v.screenshot].filter(Boolean).join('\n');
      case 'remark':
        return text(v.remark!);
      case 'brand':
        return text(v.brand === '—' ? '' : v.brand!);
      case 'pic':
        return text(v.pic!);
      default:
        return '';
    }
  });
}
const colLetter = (i: number) => (i < 26 ? String.fromCharCode(65 + i) : `${String.fromCharCode(64 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`);
const marker = (findingId: string) => `QA:${findingId}`;

async function findRow(sh: Sheets, sheetId: string, tab: string, findingId: string): Promise<number | null> {
  const notes = await sh.notesOfColumnA(sheetId, tab, 3000);
  const i = notes.findIndex((n) => !!n && n.includes(marker(findingId)));
  return i < 0 ? null : i + 1;
}

async function writeRow(sh: Sheets, sheetId: string, tab: string, findingId: string, v: Record<string, string>, knownRow: number | null): Promise<number> {
  const info = await sh.info(sheetId);
  const gid = info.tabs.get(tab);
  if (gid === undefined) throw new SheetsError(`the Sheet "${info.title}" has no tab "${tab}"`, 404);
  const header = (await sh.values(sheetId, `'${tab}'!A1:Z1`))[0] ?? [];
  const { cols, last } = mapHeader(header);
  if (last < 1 || !cols.includes('date')) throw new SheetsError(`tab "${tab}" has no header row (Date, CS Name, Subject …) in row 1`, 422);
  let row = knownRow ?? (await findRow(sh, sheetId, tab, findingId));
  const isNew = !row;
  if (!row) {
    // First empty row under the last filled one (in the report's own columns only).
    const vals = await sh.values(sheetId, `'${tab}'!A1:${colLetter(last)}3000`);
    let lastFilled = 1;
    vals.forEach((r, i) => {
      if (r.some((c) => String(c ?? '').trim())) lastFilled = i + 1;
    });
    row = lastFilled + 1;
    // Only an empty row: read it again just before writing (someone may be typing in the Sheet).
    for (let tries = 0; ; tries++) {
      const now = (await sh.values(sheetId, `'${tab}'!A${row}:${colLetter(last)}${row}`))[0] ?? [];
      if (!now.some((c) => String(c ?? '').trim())) break;
      if (tries >= 20) throw new SheetsError(`no empty row found in tab "${tab}"`, 409);
      row++;
    }
  }
  await sh.update(sheetId, `'${tab}'!A${row}:${colLetter(last)}${row}`, rowValues(cols, v));
  if (isNew)
    await sh.batch(sheetId, [
      {
        updateCells: {
          range: { sheetId: gid, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 0, endColumnIndex: 1 },
          rows: [{ values: [{ note: `${marker(findingId)} · written by the QA system; it removes this row if the mistake is rejected.` }] }],
          fields: 'note',
        },
      },
    ]);
  return row;
}

async function deleteRow(sh: Sheets, sheetId: string, tab: string, findingId: string): Promise<boolean> {
  const info = await sh.info(sheetId);
  const gid = info.tabs.get(tab);
  if (gid === undefined) return false;
  const row = await findRow(sh, sheetId, tab, findingId);
  if (!row) return false;
  const header = (await sh.values(sheetId, `'${tab}'!A1:Z1`))[0] ?? [];
  const { last } = mapHeader(header);
  // Only the report's columns move up: the monthly totals beside them stay where they are.
  await sh.batch(sheetId, [
    { deleteRange: { range: { sheetId: gid, startRowIndex: row - 1, endRowIndex: row, startColumnIndex: 0, endColumnIndex: Math.max(last, 0) + 1 }, shiftDimension: 'ROWS' } },
  ]);
  return true;
}

// ------------------------------------------------------------------ one finding
type Result = { state: Post['state']; note: string | null };

async function syncOne(env: Env, s: NotifySettings, post: Post, opts: { fetch?: FetchFn }): Promise<Result> {
  const db = env.DB;
  const d = await loadDetail(db, post.finding_id);
  if (!d) return { state: 'skipped', note: 'the finding no longer exists' };
  const save = (patch: Partial<Post>) => {
    Object.assign(post, patch);
    return db
      .prepare(
        `UPDATE finding_posts SET target_id = ?2, tg_chat_id = ?3, tg_thread_id = ?4, tg_message_id = ?5, sheet_id = ?6, sheet_tab = ?7, sheet_row = ?8, updated_at = ?9 WHERE finding_id = ?1`,
      )
      .bind(post.finding_id, post.target_id, post.tg_chat_id, post.tg_thread_id, post.tg_message_id, post.sheet_id, post.sheet_tab, post.sheet_row, new Date().toISOString())
      .run();
  };
  const wantPosted = d.decision === 'confirmed';
  const wasPosted = !!(post.tg_message_id || post.sheet_row);

  if (!wantPosted) {
    if (!wasPosted) return { state: post.state === 'posted' ? 'withdrawn' : 'skipped', note: 'not confirmed' };
    const notes: string[] = [];
    if (post.tg_message_id && post.tg_chat_id && s.tgToken) {
      const tg = new Telegram(s.tgToken, opts.fetch);
      const tt = await db.prepare(`SELECT tags, template FROM notify_targets WHERE id = ?1`).bind(post.target_id ?? '').first<{ tags: string | null; template: string | null }>();
      const v = { ...(await fieldsOf(db, d, s.origin)), tags: tt?.tags ?? '' };
      await tg.editMessage(post.tg_chat_id, post.tg_message_id, withdrawnMessage(renderMessage(tt?.template || s.template, v), d.decidedBy, d.decisionComment));
      notes.push('Telegram: marked WITHDRAWN');
      // Withdrawn in the QA system (not with the button): say so in the group.
      if (post.state === 'posted' && post.tg_state !== 'withdrawn') {
        const z = zoned(Date.now(), s.tg.tz);
        await tg
          .sendMessage(post.tg_chat_id, post.tg_thread_id, fill(s.tg.msg_web_withdrawn, { name: d.decidedBy ?? 'QA', reason: d.decisionComment ?? '', time: z.time, date: z.date, tz: s.tg.tz_label }, escHtml), { replyTo: post.tg_message_id })
          .catch(() => undefined);
      }
    }
    if (post.sheet_id && post.sheet_tab && s.googleKey) {
      const removed = await deleteRow(new Sheets(s.googleKey, opts.fetch), post.sheet_id, post.sheet_tab, post.finding_id);
      notes.push(removed ? 'Sheet: row removed' : 'Sheet: row was already gone');
      await save({ sheet_row: null });
    }
    return { state: 'withdrawn', note: notes.join(' · ') || null };
  }

  const ws = d.teamWorkspace ?? d.workspace;
  if (!d.teamType) return { state: 'skipped', note: `agent "${d.realName?.trim() || d.agentName}" has no Internal / Outsource type (Agents & Teams → Edit)` };
  const target = await db
    .prepare(`SELECT id, tg_chat_id, sheet_id, sheet_enabled, tags, template FROM notify_targets WHERE workspace = ?1 AND team_type = ?2`)
    .bind(ws ?? '', d.teamType)
    .first<{ id: string; tg_chat_id: string | null; sheet_id: string | null; sheet_enabled: number; tags: string | null; template: string | null }>();
  if (!target) return { state: 'skipped', note: `no destination for ${ws ?? '?'} ${d.teamType}` };
  const v: Record<string, string> = { ...(await fieldsOf(db, d, s.origin)), tags: target.tags ?? '' };
  const notes: string[] = [];
  let did = false;

  // Telegram
  if (target.tg_chat_id && s.tgToken) {
    const tg = new Telegram(s.tgToken, opts.fetch);
    const html = renderMessage(target.template || s.template, v);
    let sent = false;
    const keyboard = wantsButtons(s, post) ? buttons(s, post.finding_id) : null;
    if (post.tg_message_id && post.tg_chat_id === target.tg_chat_id) {
      const r = await tg.editMessage(post.tg_chat_id, post.tg_message_id, html, keyboard);
      sent = r !== 'gone';
      // Confirmed again in the QA system after it was withdrawn: say so in the group.
      if (sent && post.state === 'withdrawn') {
        const z = zoned(Date.now(), s.tg.tz);
        await tg
          .sendMessage(post.tg_chat_id, post.tg_thread_id, fill(s.tg.msg_web_confirmed, { name: d.confirmedBy ?? 'QA', time: z.time, date: z.date, tz: s.tg.tz_label }, escHtml), { replyTo: post.tg_message_id })
          .catch(() => undefined);
      }
    }
    if (!sent) {
      const topic = await db
        .prepare(`SELECT thread_id FROM notify_topics WHERE target_id = ?1 AND lower(brand) = lower(?2)`)
        .bind(target.id, d.brand ?? '')
        .first<{ thread_id: string }>();
      const m = await tg.sendMessage(target.tg_chat_id, topic?.thread_id ?? null, html, { keyboard });
      await save({ target_id: target.id, tg_chat_id: target.tg_chat_id, tg_thread_id: topic?.thread_id ?? null, tg_message_id: String(m.message_id) });
      if (keyboard)
        await db
          .prepare(`UPDATE finding_posts SET tg_state = 'waiting', tg_sent_at = ?2, tg_reminded_at = NULL WHERE finding_id = ?1`)
          .bind(post.finding_id, Date.now())
          .run();
      if (!topic) notes.push(`no topic set for brand "${d.brand ?? '—'}": sent to the group's General`);
    }
    did = true;
  } else if (target.tg_chat_id) notes.push('Telegram: no bot token'); // no group = this team type has no Telegram group: fine

  // Google Sheet
  const year = Number(d.date.slice(0, 4));
  const yearSheet = await db.prepare(`SELECT sheet_id FROM notify_sheets WHERE target_id = ?1 AND year = ?2`).bind(target.id, year).first<{ sheet_id: string }>();
  const sheetId = yearSheet?.sheet_id ?? null;
  if (target.sheet_enabled && sheetId && s.googleKey) {
    const sh = new Sheets(s.googleKey, opts.fetch);
    const tab = MONTH_TABS[Number(d.date.slice(5, 7)) - 1]!;
    const extra = tgRemark(s, post);
    const sv = extra ? { ...v, remark: `${v.remark}\n${extra}` } : v;
    // Moved to another Sheet or tab (settings changed): take the old row away first.
    if (post.sheet_row && post.sheet_id && post.sheet_tab && (post.sheet_id !== sheetId || post.sheet_tab !== tab)) {
      await deleteRow(sh, post.sheet_id, post.sheet_tab, post.finding_id).catch(() => false);
      await save({ sheet_row: null });
    }
    const row = await writeRow(sh, sheetId, tab, post.finding_id, sv, null);
    await save({ target_id: target.id, sheet_id: sheetId, sheet_tab: tab, sheet_row: row });
    did = true;
  } else if (target.sheet_enabled) notes.push(!s.googleKey ? 'Sheet: no Google key' : `Sheet: no Sheet for ${year}`);
  else if (sheetId) notes.push(`Sheet: off for ${ws ?? ''} ${d.teamType} (tick "Write to the Google Sheet")`);

  return { state: did ? 'posted' : 'skipped', note: notes.join(' · ') || null };
}

/** Work through queued findings (oldest first). */
export async function processNotifications(env: Env, opts: { limit?: number; fetch?: FetchFn; now?: number } = {}): Promise<{ done: number; failed: number }> {
  const db = env.DB;
  const now = opts.now ?? Date.now();
  const { results } = await db
    .prepare(`SELECT * FROM finding_posts WHERE next_at > 0 AND next_at <= ?1 ORDER BY next_at LIMIT ?2`)
    .bind(now, opts.limit ?? 10)
    .all<Post>();
  if (!results.length) return { done: 0, failed: 0 };
  const s = await loadSettings(db, env.PASSWORD_PEPPER);
  let done = 0;
  let failed = 0;
  for (const post of results) {
    // Claim it so a parallel run does not send it twice.
    const claim = await db
      .prepare(`UPDATE finding_posts SET next_at = ?2 WHERE finding_id = ?1 AND next_at = ?3`)
      .bind(post.finding_id, now + 5 * 60_000, (post as unknown as { next_at: number }).next_at)
      .run();
    if (!claim.meta.changes) continue;
    if (!s.enabled) {
      await db
        .prepare(`UPDATE finding_posts SET next_at = 0, state = CASE WHEN state = 'pending' THEN 'skipped' ELSE state END, note = ?2, updated_at = ?3 WHERE finding_id = ?1`)
        .bind(post.finding_id, 'notifications are switched off', new Date().toISOString())
        .run();
      continue;
    }
    try {
      const r = await syncOne(env, s, post, opts);
      await db
        .prepare(`UPDATE finding_posts SET state = ?2, note = ?3, next_at = 0, attempts = 0, updated_at = ?4 WHERE finding_id = ?1`)
        .bind(post.finding_id, r.state, r.note, new Date().toISOString())
        .run();
      done++;
    } catch (e) {
      failed++;
      const attempts = post.attempts + 1;
      const wait = e instanceof TelegramError && e.retryAfter ? e.retryAfter * 1000 : (BACKOFF_MIN[Math.min(attempts - 1, BACKOFF_MIN.length - 1)] ?? 60) * 60_000;
      const giveUp = attempts >= MAX_ATTEMPTS;
      await db
        .prepare(`UPDATE finding_posts SET attempts = ?2, next_at = ?3, note = ?4, state = CASE WHEN ?5 = 1 THEN 'failed' ELSE state END, updated_at = ?6 WHERE finding_id = ?1`)
        .bind(post.finding_id, attempts, giveUp ? 0 : now + wait, (e as Error).message.slice(0, 500), giveUp ? 1 : 0, new Date().toISOString())
        .run();
    }
  }
  return { done, failed };
}
