/**
 * Updates from the QA bot (Telegram webhook): Confirm / Withdraw presses under a mistake message, and the reason
 * a member writes when withdrawing. Each press is recorded; afterwards the buttons go away and only the QA system
 * can change the mistake. Settings and texts are in Notifications → Telegram buttons.
 */
import type { Env } from '../env';
import { fill, loadSettings, zoned, type NotifySettings } from './settings';
import { buttons, enqueueStmt, processNotifications, whoText } from './sync';
import { Telegram, escHtml, type FetchFn, type TgChat } from './telegram';

/** The account withdrawals made in Telegram are recorded under (migration 0086). */
export const TELEGRAM_USER_ID = 'user-telegram';

interface TgUser {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
}
interface TgMsg {
  message_id: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  message_thread_id?: number;
  is_topic_message?: boolean;
  forum_topic_created?: { name: string };
  reply_to_message?: { message_id: number; forum_topic_created?: { name: string } };
}
export interface TgUpdate {
  message?: TgMsg;
  callback_query?: { id: string; from: TgUser; data?: string; message?: { message_id: number; chat: TgChat } };
  my_chat_member?: { chat: TgChat };
}

interface PostRow {
  finding_id: string;
  session_id: string;
  state: string;
  tg_chat_id: string | null;
  tg_thread_id: string | null;
  tg_message_id: string | null;
  tg_state: string | null;
  ask_message_id: string | null;
  ask_user_id: string | null;
}

const nameOf = (u: TgUser) => [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id);
/** Mention that works with or without a username (HTML). */
const mentionOf = (u: TgUser) => (u.username ? `@${escHtml(u.username)}` : `<a href="tg://user?id=${u.id}">${escHtml(nameOf(u))}</a>`);

function texts(s: NotifySettings, u: TgUser, extra: Record<string, string> = {}) {
  const z = zoned(Date.now(), s.tg.tz);
  return { name: whoText(nameOf(u), u.username ?? null), time: z.time, date: z.date, tz: s.tg.tz_label, ...extra };
}

async function log(db: D1Database, findingId: string, action: string, u: TgUser | null, reason: string | null = null) {
  await db
    .prepare(`INSERT INTO tg_actions (id, finding_id, action, by_name, by_username, by_id, reason) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`)
    .bind(crypto.randomUUID(), findingId, action, u ? nameOf(u) : null, u?.username ?? null, u ? String(u.id) : null, reason)
    .run();
}

/** Latest confirm / reject decision in the QA system. */
async function decision(db: D1Database, findingId: string): Promise<string | null> {
  const r = await db
    .prepare(`SELECT decision FROM qa_reviews WHERE finding_id = ?1 AND decision IN ('confirmed','rejected') ORDER BY created_at DESC, id DESC LIMIT 1`)
    .bind(findingId)
    .first<{ decision: string }>();
  return r?.decision ?? null;
}

export async function handleUpdate(env: Env, u: TgUpdate, opts: { fetch?: FetchFn; background?: (p: Promise<unknown>) => void } = {}): Promise<void> {
  const db = env.DB;
  const later = opts.background ?? ((p: Promise<unknown>) => void p);
  const s = await loadSettings(db, env.PASSWORD_PEPPER);
  if (!s.tgToken) return;
  const tg = new Telegram(s.tgToken, opts.fetch);

  // Remember groups and topics (their IDs are shown in Notifications).
  const seenChat = u.message?.chat ?? u.my_chat_member?.chat;
  if (seenChat && seenChat.type !== 'private') {
    const m = u.message;
    const thread = m?.message_thread_id && (m.is_topic_message || m.forum_topic_created) ? String(m.message_thread_id) : '';
    const topic = m?.forum_topic_created?.name ?? m?.reply_to_message?.forum_topic_created?.name ?? null;
    await db
      .prepare(
        `INSERT INTO tg_seen (chat_id, thread_id, title, topic) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(chat_id, thread_id) DO UPDATE SET title = excluded.title, topic = COALESCE(excluded.topic, tg_seen.topic)
         WHERE tg_seen.title IS NOT excluded.title OR (excluded.topic IS NOT NULL AND tg_seen.topic IS NOT excluded.topic)`,
      )
      .bind(String(seenChat.id), thread, seenChat.title ?? null, topic)
      .run();
  }

  // ---------------------------------------------------------------- button presses
  const q = u.callback_query;
  if (q?.data && q.message) {
    const [kind, findingId] = q.data.split(':') as [string, string];
    const post = await db.prepare(`SELECT * FROM finding_posts WHERE finding_id = ?1`).bind(findingId ?? '').first<PostRow>();
    const sameMessage = post && post.tg_chat_id === String(q.message.chat.id) && post.tg_message_id === String(q.message.message_id);
    if (!post || !sameMessage) return void (await tg.answerCallback(q.id, 'This mistake is no longer here.'));
    if (post.tg_state !== 'waiting' || post.state !== 'posted' || (await decision(db, post.finding_id)) !== 'confirmed') {
      await tg.editButtons(post.tg_chat_id!, post.tg_message_id!, null).catch(() => undefined);
      return void (await tg.answerCallback(q.id, 'Already done: it can only be changed in the QA system now.'));
    }
    if (kind === 'c') {
      const now = Date.now();
      await db.batch([
        db
          .prepare(`UPDATE finding_posts SET tg_state = 'confirmed', tg_by = ?2, tg_username = ?3, tg_at = ?4, ask_message_id = NULL, ask_user_id = NULL, ask_at = NULL WHERE finding_id = ?1`)
          .bind(post.finding_id, nameOf(q.from), q.from.username ?? null, now),
        enqueueStmt(db, post.finding_id, post.session_id, true),
      ]);
      await log(db, post.finding_id, 'confirm', q.from);
      await dropAsk(tg, post);
      await tg.answerCallback(q.id, 'Confirmed');
      await tg.editButtons(post.tg_chat_id!, post.tg_message_id!, null).catch(() => undefined);
      await tg.sendMessage(post.tg_chat_id!, post.tg_thread_id, fill(s.tg.msg_confirmed, texts(s, q.from), escHtml), { replyTo: post.tg_message_id });
      later(processNotifications(env, { limit: 3, fetch: opts.fetch }).catch(() => undefined)); // Sheet remark
      return;
    }
    if (kind === 'w') {
      await tg.answerCallback(q.id, s.tg.ask_sure);
      await tg.editButtons(post.tg_chat_id!, post.tg_message_id!, [
        [
          { text: s.tg.btn_yes, callback_data: `wy:${post.finding_id}` },
          { text: s.tg.btn_no, callback_data: `wn:${post.finding_id}` },
        ],
      ]);
      return;
    }
    if (kind === 'wn') {
      await tg.answerCallback(q.id);
      await tg.editButtons(post.tg_chat_id!, post.tg_message_id!, buttons(s, post.finding_id));
      await log(db, post.finding_id, 'withdraw_cancelled', q.from);
      return;
    }
    if (kind === 'wy') {
      await tg.answerCallback(q.id);
      // The buttons stay (someone else may confirm meanwhile); the reason comes as a reply to this message.
      await tg.editButtons(post.tg_chat_id!, post.tg_message_id!, buttons(s, post.finding_id));
      await dropAsk(tg, post); // an earlier question (pressed twice) is replaced
      const ask = await tg.sendMessage(post.tg_chat_id!, post.tg_thread_id, fill(s.tg.msg_ask_reason, { ...texts(s, q.from), mention: '\u0000' }, escHtml).replace('\u0000', mentionOf(q.from)), {
        replyTo: post.tg_message_id,
        forceReply: true,
      });
      await db
        .prepare(`UPDATE finding_posts SET ask_message_id = ?2, ask_user_id = ?3, ask_at = ?4 WHERE finding_id = ?1`)
        .bind(post.finding_id, String(ask.message_id), String(q.from.id), Date.now())
        .run();
      await log(db, post.finding_id, 'withdraw_asked', q.from);
      return;
    }
    await tg.answerCallback(q.id);
    return;
  }

  // ---------------------------------------------------------------- the reason for a withdrawal
  const m = u.message;
  if (m?.reply_to_message && m.from && m.text?.trim()) {
    // The reason is a reply to the bot's question, or (also accepted) to the mistake message itself.
    const post = await db
      .prepare(`SELECT * FROM finding_posts WHERE tg_chat_id = ?2 AND ask_message_id IS NOT NULL AND (ask_message_id = ?1 OR tg_message_id = ?1)`)
      .bind(String(m.reply_to_message.message_id), String(m.chat.id))
      .first<PostRow>();
    if (!post || post.ask_user_id !== String(m.from.id)) return;
    if (post.tg_state !== 'waiting' || (await decision(db, post.finding_id)) !== 'confirmed') {
      await dropAsk(tg, post);
      await db.prepare(`UPDATE finding_posts SET ask_message_id = NULL, ask_user_id = NULL, ask_at = NULL WHERE finding_id = ?1`).bind(post.finding_id).run();
      await tg.sendMessage(post.tg_chat_id!, post.tg_thread_id, 'This mistake was already handled: it can only be changed in the QA system now.', { replyTo: String(m.message_id) });
      return;
    }
    const reason = m.text.trim().slice(0, 1000);
    const now = Date.now();
    await db.batch([
      db
        .prepare(
          `INSERT INTO qa_reviews (id, finding_id, session_id, reviewer_id, decision, comment, created_at) VALUES (?1, ?2, ?3, ?4, 'rejected', ?5, ?6)`,
        )
        .bind(crypto.randomUUID(), post.finding_id, post.session_id, TELEGRAM_USER_ID, `Withdrawn on Telegram by ${whoText(nameOf(m.from), m.from.username ?? null)}: ${reason}`, new Date(now).toISOString()),
      db
        .prepare(
          `UPDATE finding_posts SET tg_state = 'withdrawn', tg_by = ?2, tg_username = ?3, tg_at = ?4, tg_reason = ?5, ask_message_id = NULL, ask_user_id = NULL, ask_at = NULL WHERE finding_id = ?1`,
        )
        .bind(post.finding_id, nameOf(m.from), m.from.username ?? null, now, reason),
      enqueueStmt(db, post.finding_id, post.session_id, true),
    ]);
    await log(db, post.finding_id, 'withdraw', m.from, reason);
    await dropAsk(tg, post);
    await tg.sendMessage(post.tg_chat_id!, post.tg_thread_id, fill(s.tg.msg_withdrawn, texts(s, m.from, { reason }), escHtml), { replyTo: post.tg_message_id });
    // Marks the message WITHDRAWN (no buttons) and removes the Sheet row.
    later(processNotifications(env, { limit: 3, fetch: opts.fetch }).catch(() => undefined));
  }
}

/** Removes the bot's "please reply with the reason" message: Telegram then also drops its reply bar. */
async function dropAsk(tg: Telegram, post: { tg_chat_id: string | null; ask_message_id: string | null }) {
  if (post.tg_chat_id && post.ask_message_id) await tg.deleteMessage(post.tg_chat_id, post.ask_message_id);
}

/** A question for a withdrawal reason nobody answered within this time is removed (the buttons stay). */
const ASK_TIMEOUT_MS = 30 * 60_000;

/** Removes unanswered questions for a reason (older than 30 minutes); the mistake keeps its two buttons. */
export async function dropStaleAsks(env: Env, s: NotifySettings, opts: { fetch?: FetchFn; now?: number } = {}): Promise<number> {
  if (!s.tgToken) return 0;
  const now = opts.now ?? Date.now();
  const { results } = await env.DB
    .prepare(`SELECT finding_id, tg_chat_id, ask_message_id FROM finding_posts WHERE ask_message_id IS NOT NULL AND COALESCE(ask_at, 0) <= ?1 LIMIT 10`)
    .bind(now - ASK_TIMEOUT_MS)
    .all<{ finding_id: string; tg_chat_id: string | null; ask_message_id: string | null }>();
  const tg = new Telegram(s.tgToken, opts.fetch);
  for (const r of results) {
    await dropAsk(tg, r);
    await env.DB.prepare(`UPDATE finding_posts SET ask_message_id = NULL, ask_user_id = NULL, ask_at = NULL WHERE finding_id = ?1 AND ask_message_id = ?2`).bind(r.finding_id, r.ask_message_id).run();
  }
  return results.length;
}

/** Reminders for mistakes nobody pressed a button on (every N days, set in Notifications). */
export async function sendReminders(env: Env, s: NotifySettings, opts: { fetch?: FetchFn; now?: number } = {}): Promise<number> {
  const days = Number(s.tg.reminder_days);
  if (s.tg.tg_reminder !== '1' || !s.tgToken || !s.tgConnected || !(days > 0)) return 0;
  const db = env.DB;
  const now = opts.now ?? Date.now();
  const due = now - days * 86_400_000;
  const { results } = await db
    .prepare(
      `SELECT p.finding_id, p.tg_chat_id, p.tg_thread_id, p.tg_message_id, t.tags FROM finding_posts p LEFT JOIN notify_targets t ON t.id = p.target_id
        WHERE p.tg_state = 'waiting' AND p.state = 'posted' AND p.tg_message_id IS NOT NULL AND COALESCE(p.tg_reminded_at, p.tg_sent_at) <= ?1
        ORDER BY COALESCE(p.tg_reminded_at, p.tg_sent_at) LIMIT 10`,
    )
    .bind(due)
    .all<{ finding_id: string; tg_chat_id: string; tg_thread_id: string | null; tg_message_id: string; tags: string | null }>();
  const tg = new Telegram(s.tgToken, opts.fetch);
  let sent = 0;
  for (const r of results) {
    await db.prepare(`UPDATE finding_posts SET tg_reminded_at = ?2 WHERE finding_id = ?1`).bind(r.finding_id, now).run();
    try {
      const z = zoned(now, s.tg.tz);
      await tg.sendMessage(r.tg_chat_id, r.tg_thread_id, fill(s.tg.msg_reminder, { tags: r.tags ?? '', time: z.time, date: z.date, tz: s.tg.tz_label }, escHtml), { replyTo: r.tg_message_id });
      await log(db, r.finding_id, 'reminder', null);
      sent++;
    } catch {
      /* next time */
    }
  }
  return sent;
}
