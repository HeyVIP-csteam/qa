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

export interface NotifySettings {
  enabled: boolean;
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
