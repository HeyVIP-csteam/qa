import { Hono } from 'hono';
import { z } from 'zod';
import { detectLanguage, isRomanizedSouthAsian, type ChatMessage } from '@icx/shared';
import type { AppEnv } from '../env';
import { currencyScope, mustUser, requireAuth, requirePermission, teamScope } from '../auth/middleware';
import { HttpError, body } from '../lib/http';
import { UsageGuard } from '../usage/guard';
import { isInLanguage, looksBroken, translateMessage } from '../usage/ai';
import { readPicture, transcribeVoice } from '../usage/media';
import { TRANSLATION_TARGETS, getTranslationSettings } from './settings';

/**
 * Chat translation with Cloudflare Workers AI (free daily allowance only, through UsageGuard).
 * The original messages are never changed; translations are stored per chat and target language,
 * so a chat is paid for once. Long chats are translated in batches (one request per batch) to
 * stay inside the free plan's per-request limits.
 */
export const translateRoutes = new Hono<AppEnv>();
// Middleware on each route (not '*'): these routes share the /chats prefix with the chat list.
const guardMw = [requireAuth, requirePermission('chats.translate')] as const;

export const TARGET_CODES: Record<(typeof TRANSLATION_TARGETS)[number], string> = {
  english: 'en',
  chinese: 'zh',
};
/** Languages the translation model reads (detected by script). Romanised Hindi / Urdu go to the instruction model instead. */
const SOURCE_OK = new Set(['en', 'zh', 'ja', 'ko', 'vi', 'th', 'hi', 'bn', 'pa', 'ta', 'kn', 'ur', 'roman']);
/** Scripts the translation model does not know (Telugu): they go to the instruction model, like romanised text. */
// Scripts the small translation model handles badly (it loops or answers nonsense): the instruction model translates them.
const LLM_SCRIPTS = new Set(['te', 'kn']);
export const BATCH = 12;
const MAX_CHARS = 2000;

async function loadChat(db: D1Database, user: Parameters<typeof teamScope>[0], id: string) {
  const row = await db
    .prepare(`SELECT s.id, s.messages_json, s.workspace, a.team_id FROM chat_sessions s JOIN agents a ON a.id = s.agent_id WHERE s.id = ?1`)
    .bind(id)
    .first<{ id: string; messages_json: string | null; workspace: string | null; team_id: string | null }>();
  const scope = teamScope(user);
  const cur = currencyScope(user);
  if (!row || (!scope.all && row.team_id !== scope.teamId) || (cur && !cur.includes(row.workspace ?? ''))) throw new HttpError(404, 'CHAT_NOT_FOUND');
  return { id: row.id, messages: (row.messages_json ? JSON.parse(row.messages_json) : []) as ChatMessage[] };
}

/** Which messages need the model for this target, and which are skipped (and why). */
export function plan(messages: ChatMessage[], target: string, done: Record<string, string>) {
  const todo: { m: ChatMessage; source: string }[] = [];
  // 'roman' = romanised Hindi / Urdu (translated by the instruction model)
  const skipped: Record<string, 'same_language' | 'no_text' | 'not_supported'> = {};
  for (const m of messages) {
    // A stored translation that is not in the target language (an old model answered in romanised Hindi) is done again.
    if (done[m.seq] !== undefined && (done[m.seq] === '' || ((isInLanguage(done[m.seq]!, target) || !/\p{L}{3}/u.test(done[m.seq]!)) && !looksBroken(done[m.seq]!, m.content)))) continue;
    if (done[m.seq] !== undefined) delete done[m.seq];
    const text = m.content.trim();
    if (!text || /^\[[a-z ]{2,30}\]$/i.test(text) || !/\p{L}/u.test(text)) {
      skipped[m.seq] = 'no_text';
      continue;
    }
    const detected = detectLanguage(text);
    const source = (detected === 'en' && isRomanizedSouthAsian(text)) || LLM_SCRIPTS.has(detected) ? 'roman' : detected;
    if (source === target) skipped[m.seq] = 'same_language';
    else if (!SOURCE_OK.has(source)) skipped[m.seq] = 'not_supported';
    else todo.push({ m, source });
  }
  return { todo, skipped };
}

const targetSchema = z.enum(TRANSLATION_TARGETS);

translateRoutes.get('/:id/translation', ...guardMw, async (c) => {
  const user = mustUser(c.get('user'));
  const settings = await getTranslationSettings(c.env.DB);
  const target = targetSchema.catch(settings.defaultTargetLang).parse(c.req.query('target'));
  const chat = await loadChat(c.env.DB, user, c.req.param('id'));
  const row = await c.env.DB.prepare(`SELECT translated_json FROM translations WHERE session_id = ?1 AND target_lang = ?2`)
    .bind(chat.id, target)
    .first<{ translated_json: string }>();
  const done = row ? (JSON.parse(row.translated_json) as Record<string, string>) : {};
  const { todo, skipped } = plan(chat.messages, TARGET_CODES[target], done);
  return c.json({ target, targets: TRANSLATION_TARGETS, defaultTarget: settings.defaultTargetLang, translations: done, skipped, remaining: todo.length });
});

translateRoutes.post('/:id/translate', ...guardMw, async (c) => {
  const user = mustUser(c.get('user'));
  const db = c.env.DB;
  const settings = await getTranslationSettings(db);
  const input = await body(c, z.object({ target: targetSchema.optional(), seq: z.number().int().min(1).optional() }));
  const target = input.target ?? settings.defaultTargetLang;
  const code = TARGET_CODES[target];
  const chat = await loadChat(db, user, c.req.param('id'));
  const row = await db.prepare(`SELECT translated_json FROM translations WHERE session_id = ?1 AND target_lang = ?2`).bind(chat.id, target).first<{ translated_json: string }>();
  const done = row ? (JSON.parse(row.translated_json) as Record<string, string>) : {};
  const planned = plan(chat.messages, code, done);
  const { skipped } = planned;
  let { todo } = planned;
  // "Translate this message": one message the automatic check skipped (e.g. a language it did not recognise).
  if (input.seq !== undefined) {
    const m = chat.messages.find((x) => x.seq === input.seq);
    if (!m || !/\p{L}/u.test(m.content)) throw new HttpError(404, 'MESSAGE_NOT_FOUND');
    const detected = detectLanguage(m.content);
    const source = detected === 'en' || LLM_SCRIPTS.has(detected) || !SOURCE_OK.has(detected) ? 'roman' : detected;
    todo = [{ m, source }];
    delete skipped[m.seq];
  }

  const guard = new UsageGuard(db);
  const added: Record<string, string> = {};
  let neurons = 0;
  let stop: { status: 'paused' | 'unavailable'; reason: string; resetsAt?: string; detail?: string } | null = null;
  for (const { m, source } of todo.slice(0, BATCH)) {
    const params = { text: m.content.slice(0, MAX_CHARS), targetLang: code, userId: user.id, perUserDailyNeurons: settings.perUserDailyNeurons };
    const r = await translateMessage(c.env.AI, guard, { ...params, sourceLang: source });
    if (r.status !== 'translated') {
      stop = r.status === 'paused' ? { status: 'paused', reason: r.reason, resetsAt: r.resetsAt } : { status: 'unavailable', reason: r.reason, detail: r.detail };
      break;
    }
    added[m.seq] = r.text.trim();
    neurons += r.neurons;
  }
  if (Object.keys(added).length > 0) {
    await db
      .prepare(
        `INSERT INTO translations (session_id, target_lang, translated_json, neurons, created_by) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (session_id, target_lang) DO UPDATE SET translated_json = json_patch(translations.translated_json, excluded.translated_json),
           neurons = translations.neurons + excluded.neurons, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      )
      .bind(chat.id, target, JSON.stringify(added), neurons, user.id)
      .run();
  }
  const remaining = input.seq !== undefined ? planned.todo.filter((x) => added[x.m.seq] === undefined).length : todo.length - Object.keys(added).length;
  return c.json({
    target,
    translations: { ...done, ...added },
    skipped,
    translatedNow: Object.keys(added).length,
    remaining,
    status: stop ? stop.status : remaining > 0 ? 'partial' : 'done',
    ...(stop ? { reason: stop.reason, resetsAt: stop.resetsAt ?? null, detail: stop.detail ?? null } : {}),
  });
});

// ---------------------------------------------------------------- pictures and voice messages

const MAX_PICTURE_BYTES = 4 * 1024 * 1024;
const MAX_VOICE_BYTES = 8 * 1024 * 1024;

/**
 * "Read text" on a picture or "Transcribe" on a voice message. Only links that are in this chat
 * are fetched (never any other address); the result is kept, so each one is read once.
 */
translateRoutes.post('/:id/media-text', ...guardMw, async (c) => {
  const user = mustUser(c.get('user'));
  const input = await body(c, z.object({ url: z.string().url().startsWith('https://').max(1000), kind: z.enum(['image', 'voice']) }));
  const db = c.env.DB;
  const chat = await loadChat(db, user, c.req.param('id'));
  const marker = `[${input.kind}] ${input.url}`;
  if (!chat.messages.some((m) => m.content.includes(marker))) throw new HttpError(404, 'MEDIA_NOT_IN_CHAT');

  const kept = await db.prepare(`SELECT text FROM media_texts WHERE session_id = ?1 AND url = ?2`).bind(chat.id, input.url).first<{ text: string }>();
  if (kept) return c.json({ text: kept.text, neurons: 0, cached: true });

  let res: Response;
  try {
    res = await fetch(input.url, { redirect: 'follow' });
  } catch {
    throw new HttpError(422, 'MEDIA_UNREADABLE', 'the file could not be downloaded');
  }
  if (!res.ok) throw new HttpError(422, 'MEDIA_UNREADABLE', `the file could not be downloaded (HTTP ${res.status})`);
  const limit = input.kind === 'image' ? MAX_PICTURE_BYTES : MAX_VOICE_BYTES;
  if (Number(res.headers.get('content-length') ?? 0) > limit) throw new HttpError(422, 'MEDIA_TOO_LARGE');
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > limit) throw new HttpError(422, 'MEDIA_TOO_LARGE');
  if (bytes.length === 0) throw new HttpError(422, 'MEDIA_UNREADABLE', 'the file is empty');

  const settings = await getTranslationSettings(db);
  const guard = new UsageGuard(db);
  const who = { userId: user.id, perUserDailyNeurons: settings.perUserDailyNeurons };
  const mime = (res.headers.get('content-type') ?? '').split(';')[0]!.trim() || 'image/jpeg';
  const r = input.kind === 'image' ? await readPicture(c.env.AI, guard, { bytes, mime: mime.startsWith('image/') ? mime : 'image/jpeg' }, who) : await transcribeVoice(c.env.AI, guard, bytes, who);
  if (r.status === 'paused') throw new HttpError(429, 'TRANSLATION_PAUSED', r.reason);
  if (r.status !== 'translated') throw new HttpError(503, 'MEDIA_READ_FAILED', r.detail ?? r.reason);
  const text = r.text || (input.kind === 'image' ? 'Summary: no text found in the picture.' : '(no speech found)');
  await db
    .prepare(`INSERT OR REPLACE INTO media_texts (session_id, url, kind, text, neurons, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
    .bind(chat.id, input.url, input.kind, text.slice(0, 8000), r.neurons, user.id)
    .run();
  return c.json({ text, neurons: r.neurons, cached: false });
});
