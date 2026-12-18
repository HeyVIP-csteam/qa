import { openJson, sealJson } from '../icx/secrets';
import type { ServiceAccountKey } from './sheets';

/** Default Telegram message. Values in {braces} are filled in; Telegram HTML (<b>, <i>, <s>, <a>) may be used. */
export const DEFAULT_TEMPLATE = `Hi team please review this chat thanks
{tags}

<b>Brand :</b> {brand}
<b>Date :</b> {date}
<b>Agent name:</b> {agent}
<b>Screenshot Link：</b> {screenshot}
<b>Chat Link :</b> {chat_link}

<b>Mistake :</b> {subject}

<b>Remark:</b>
{remark}`;

export const PLACEHOLDERS: { key: string; text: string }[] = [
  { key: 'tags', text: 'People to tag, set per group (Destinations)' },
  { key: 'severity', text: 'Critical / Major / Minor (the reviewer’s value when changed)' },
  { key: 'date', text: 'Chat date, DD-MM-YYYY (GMT+8)' },
  { key: 'agent', text: 'Real name (Agents & Teams), else the ICX name' },
  { key: 'icx_name', text: 'Name in ICX' },
  { key: 'team', text: 'Team' },
  { key: 'team_type', text: 'Internal / Outsource' },
  { key: 'currency', text: 'INR, PKR …' },
  { key: 'brand', text: 'Brand of the chat' },
  { key: 'subject', text: 'Sheet subject of the rule (No Follow SOP, Late Reply …)' },
  { key: 'rule', text: 'Rule title' },
  { key: 'rule_code', text: 'Rule code (SOP-F1-008)' },
  { key: 'remark', text: 'What was found, and the reviewer’s note' },
  { key: 'chat_link', text: 'Chat in ICX Genie' },
  { key: 'qa_link', text: 'Chat in the QA system, at the message' },
  { key: 'screenshot', text: 'Screenshot link added by the reviewer' },
  { key: 'pic', text: 'Who confirmed it' },
];

/** The Sheet's subject list (its "Dropdown" tab, column Subject). */
export const DEFAULT_SUBJECTS = ['No Reply', 'No Follow SOP', 'Late Reply', 'Wrong Information', 'Angry With Player', 'No solution', 'No explanation', 'Warning letter', 'Verbal warning'];

/** The mistake list in use (Notifications → Mistake list), else the Sheet's default list. */
export async function subjectList(db: D1Database): Promise<string[]> {
  const row = await db.prepare(`SELECT value FROM notify_settings WHERE key = 'subjects'`).first<{ value: string }>();
  try {
    const v = row ? (JSON.parse(row.value) as unknown) : null;
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) return v as string[];
  } catch {
    /* default */
  }
  return DEFAULT_SUBJECTS;
}

/** Rule code of a mistake added by hand: MANUAL-WRONG-INFORMATION. */
export function manualRuleCode(subject: string): string {
  return `MANUAL-${subject.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'OTHER'}`;
}

/** A first guess of the subject of a rule, from its title and mistake category; changed in Notifications. */
export function defaultSubject(title: string, category: string): string {
  const t = title.toLowerCase();
  if (/\b(late|later|first) repl|within \d+ ?min|reply time|response time/.test(t)) return 'Late Reply';
  if (/no reply|unanswered|did not reply|left unanswered|no response/.test(t)) return 'No Reply';
  if (/rude|angry|polite|insult|argue/.test(t)) return 'Angry With Player';
  if (/solution|next step|resolve/.test(t)) return 'No solution';
  if (/explain|explanation|reason/.test(t)) return 'No explanation';
  if (/brand|wrong|correct information|guarantee|promise/.test(t)) return 'Wrong Information';
  if (['wrong_information', 'incorrect_reply', 'missing_information'].includes(category)) return 'Wrong Information';
  return 'No Follow SOP';
}

/** Telegram buttons (second check in the group): texts and options, all set in Notifications. */
export const TG_DEFAULTS = {
  tg_buttons: '1',
  tg_reminder: '1',
  reminder_days: '7',
  tz: 'Asia/Colombo',
  tz_label: 'Sri Lanka time',
  btn_confirm: '✅ Confirm',
  btn_withdraw: '↩️ Withdraw',
  ask_sure: 'Withdraw this mistake?',
  btn_yes: 'Yes, withdraw',
  btn_no: 'No',
  msg_confirmed: '✅ Confirmed mistake recorded · {time} ({tz})\nConfirmed by: {name}',
  msg_ask_reason: '{mention} please reply to this message with the reason for withdrawing.',
  msg_withdrawn: '↩️ Mistake withdrawn · {time} ({tz})\nWithdrawn by: {name}\nReason: "{reason}"',
  msg_reminder: '⏰ Reminder: this mistake is still waiting for Confirm or Withdraw. {tags}',
  remark_confirmed: 'Confirmed on TG by {name} · {date} {time} ({tz})',
  msg_web_withdrawn: '↩️ Withdrawn in the QA system by {name} · {time} ({tz})\nReason: "{reason}"',
  msg_web_confirmed: '✅ Confirmed again in the QA system by {name} · {time} ({tz})',
};
export type TgKey = keyof typeof TG_DEFAULTS;
export const TG_KEYS = Object.keys(TG_DEFAULTS) as TgKey[];

export interface NotifySettings {
  enabled: boolean;
  /** Telegram button texts and options (defaults filled in). */
  tg: Record<TgKey, string>;
  /** The bot receives presses (webhook connected). */
  tgConnected: boolean;
  tgSecret: string | null;
  tgToken: string | null;
  googleKey: ServiceAccountKey | null;
  template: string;
  /** Address of the QA system, for {qa_link}. */
  origin: string | null;
}

export async function loadSettings(db: D1Database, pepper: string | undefined): Promise<NotifySettings> {
  const { results } = await db.prepare(`SELECT key, value FROM notify_settings`).all<{ key: string; value: string }>();
  const m = new Map(results.map((r) => [r.key, r.value]));
  const open = async <T>(k: string) => {
    try {
      return await openJson<T>(pepper, m.get(k));
    } catch {
      return null;
    }
  };
  return {
    enabled: m.get('enabled') === '1',
    tgToken: (await open<{ token: string }>('tg_token'))?.token ?? null,
    googleKey: await open<ServiceAccountKey>('google_key'),
    template: m.get('template') || DEFAULT_TEMPLATE,
    origin: m.get('origin') ?? null,
    tg: Object.fromEntries(TG_KEYS.map((k) => [k, m.get(`tg.${k}`) ?? TG_DEFAULTS[k]])) as Record<TgKey, string>,
    tgConnected: m.get('tg_connected') === '1',
    tgSecret: (await open<{ secret: string }>('tg_secret'))?.secret ?? null,
  };
}

export function setStmt(db: D1Database, key: string, value: string): D1PreparedStatement {
  return db
    .prepare(`INSERT INTO notify_settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .bind(key, value, new Date().toISOString());
}

export async function sealedStmt(db: D1Database, pepper: string | undefined, key: string, value: unknown): Promise<D1PreparedStatement> {
  return setStmt(db, key, await sealJson(pepper, value));
}

/** Time in the chosen zone, e.g. "07:28" and "18-12-2026". */
export function zoned(ms: number, tz: string): { time: string; date: string } {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms));
    const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
    return { time: `${g('hour')}:${g('minute')}`, date: `${g('day')}-${g('month')}-${g('year')}` };
  } catch {
    const d = new Date(ms).toISOString();
    return { time: d.slice(11, 16), date: `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` };
  }
}

/** Fills {name}, {time} … into a text (values HTML-escaped for Telegram). */
export function fill(text: string, v: Record<string, string>, esc: (s: string) => string = (s) => s): string {
  return text.replace(/\{([a-z_]+)\}/g, (m, k: string) => (k in v ? esc(v[k] ?? '') : m));
}
