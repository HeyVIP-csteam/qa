import { z } from 'zod';
import { SENDER_TYPES, canonicalMessagesJson, detectLanguage, sha256Hex, type ChatMessage, type SenderType, businessDay, customerUsernameFrom, looksLikeBot } from '@icx/shared';
import type { UsageGuard } from '../usage/guard';
import { trackedBatch } from '../usage/d1';

/** Maximum conversations per request; keeps each request well inside the free plan's 10 ms CPU budget. */
export const MAX_SESSIONS_PER_REQUEST = 20;
export const MAX_MESSAGES_PER_SESSION = 2000;
export const MAX_MESSAGE_LENGTH = 20_000;

/** ISO 8601 with an explicit offset (Z or +08:00), so the exact moment is never ambiguous. */
const isoWithZone = z
  .string()
  .max(40)
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/, 'must be ISO 8601 with a time zone, e.g. 2026-12-06T10:15:00+08:00')
  .refine((s) => !Number.isNaN(Date.parse(s)), 'is not a valid date/time');

export const sessionSchema = z.object({
  chatId: z.string().trim().min(1).max(128),
  agent: z.object({ id: z.string().trim().min(1).max(64), name: z.string().trim().min(1).max(100) }),
  customer: z.object({ id: z.string().trim().max(128).optional() }).nullable().optional(),
  language: z.string().trim().max(16).optional(),
  messages: z
    .array(
      z.object({
        sender: z.enum(SENDER_TYPES),
        senderName: z.string().trim().max(100).optional(),
        content: z.string().max(MAX_MESSAGE_LENGTH),
        sentAt: isoWithZone,
      }),
    )
    .min(1)
    .max(MAX_MESSAGES_PER_SESSION),
});
export type IngestSession = z.infer<typeof sessionSchema>;

export type SessionStatus = 'inserted' | 'duplicate' | 'conflict' | 'invalid';
export interface SessionResult {
  /** Position of the conversation in the request's sessions array (0-based). */
  index: number;
  chatId: string | null;
  status: SessionStatus;
  reason?: string;
}

export interface PreparedSession {
  index: number;
  chatId: string;
  agentCode: string;
  agentName: string;
  customerId: string | null;
  language: string;
  messages: ChatMessage[];
  json: string;
  hash: string;
  /** Where the chat came from inside ICX (optional). */
  workspace?: string | null;
  brand?: string | null;
  channel?: string | null;
  icxTeamId?: string | null;
  /** The player's name as the source shows it, when no username is found in the messages. */
  customerName?: string | null;
}

/** Validate one conversation and turn it into the stored shape: messages ordered by time, numbered 1..n. */
export async function prepareSession(raw: unknown, index: number): Promise<{ ok: true; session: PreparedSession } | { ok: false; result: SessionResult }> {
  const chatId = typeof raw === 'object' && raw && 'chatId' in raw ? String((raw as { chatId: unknown }).chatId).slice(0, 128) : null;
  const parsed = sessionSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0]!;
    return { ok: false, result: { index, chatId, status: 'invalid', reason: `${first.path.join('.') || 'session'}: ${first.message}` } };
  }
  const s = parsed.data;
  if (!s.messages.some((m) => m.content.trim().length > 0)) {
    return { ok: false, result: { index, chatId: s.chatId, status: 'invalid', reason: 'messages: every message is empty' } };
  }

  const defaultName: Record<SenderType, string> = { agent: s.agent.name, customer: 'Customer', system: 'System', bot: 'Bot', workflow: 'Workflow' };
  // Stable sort by time; messages sent in the same instant keep the order they were sent in.
  const ordered = s.messages
    .map((m, i) => ({ m, i, t: Date.parse(m.sentAt) }))
    .sort((a, b) => a.t - b.t || a.i - b.i);
  const messages: ChatMessage[] = ordered.map(({ m, t }, k) => {
    const sentAt = new Date(t).toISOString();
    const msg: ChatMessage = { seq: k + 1, sender: m.sender, senderName: m.senderName || defaultName[m.sender], content: m.content, sentAt };
    if (m.sentAt !== sentAt) msg.rawSentAt = m.sentAt; // keep the exact original timestamp text
    return msg;
  });

  const json = canonicalMessagesJson(messages);
  return {
    ok: true,
    session: {
      index,
      chatId: s.chatId,
      agentCode: s.agent.id,
      agentName: s.agent.name,
      customerId: s.customer?.id || null,
      language: s.language || detectLanguage(messages.map((m) => m.content).join(' ')),
      messages,
      json,
      hash: await sha256Hex(json),
    },
  };
}

export async function hashCustomerId(id: string, salt: string): Promise<string> {
  return sha256Hex(`customer\u0000${salt}\u0000${id}`);
}

/**
 * Store prepared conversations. Duplicate detection is per (source, chatId):
 * same content = duplicate (idempotent re-send), different content = conflict (the original is kept).
 * Agents that do not exist yet are created from the Agent ID and name.
 */
export async function storeSessions(
  db: D1Database,
  guard: UsageGuard,
  source: string,
  customerSalt: string,
  sessions: PreparedSession[],
): Promise<SessionResult[]> {
  if (sessions.length === 0) return [];
  // Same chat twice in one call: keep the first.
  const seen = new Set<string>();
  const results: SessionResult[] = [];
  const unique = sessions.filter((s) => {
    if (seen.has(s.chatId)) {
      results.push({ index: s.index, chatId: s.chatId, status: 'duplicate', reason: 'repeated in the same request' });
      return false;
    }
    seen.add(s.chatId);
    return true;
  });

  const ph = (n: number, from = 2) => Array.from({ length: n }, (_, i) => `?${i + from}`).join(', ');
  const [existing, knownAgents] = await db.batch([
    db
      .prepare(`SELECT external_chat_id AS chatId, content_hash AS hash FROM chat_sessions WHERE source = ?1 AND external_chat_id IN (${ph(unique.length)})`)
      .bind(source, ...unique.map((s) => s.chatId)),
    db
      .prepare(`SELECT agent_code AS code FROM agents WHERE agent_code IN (${ph(unique.length, 1)})`)
      .bind(...unique.map((s) => s.agentCode)),
  ]);
  const existingHash = new Map((existing!.results as { chatId: string; hash: string }[]).map((r) => [r.chatId, r.hash]));
  const agentCodes = new Set((knownAgents!.results as { code: string }[]).map((r) => r.code));

  const toInsert: PreparedSession[] = [];
  // A chat read again with the same messages: fill in the player's name if it was missing.
  const fill: D1PreparedStatement[] = [];
  for (const s of unique) {
    const prev = existingHash.get(s.chatId);
    if (prev === undefined) toInsert.push(s);
    else if (prev === s.hash) {
      results.push({ index: s.index, chatId: s.chatId, status: 'duplicate' });
      // ICX's DI User ID replaces a name guessed from the messages; a guessed name only fills an empty one.
      if (s.customerName)
        fill.push(db.prepare(`UPDATE chat_sessions SET customer_username = ?3 WHERE source = ?1 AND external_chat_id = ?2`).bind(source, s.chatId, s.customerName));
      else {
        const guess = customerUsernameFrom(s.messages);
        if (guess)
          fill.push(
            db.prepare(`UPDATE chat_sessions SET customer_username = ?3 WHERE source = ?1 AND external_chat_id = ?2 AND customer_username IS NULL`).bind(source, s.chatId, guess),
          );
      }
    }
    else results.push({ index: s.index, chatId: s.chatId, status: 'conflict', reason: 'a different version of this chat is already stored; the original was kept' });
  }
  if (fill.length) await db.batch(fill);
  if (toInsert.length === 0) return results;

  const stmts: D1PreparedStatement[] = [];
  const newAgents = new Map<string, string>();
  for (const s of toInsert) if (!agentCodes.has(s.agentCode) && !newAgents.has(s.agentCode)) newAgents.set(s.agentCode, s.agentName);
  for (const [code, name] of newAgents) {
    stmts.push(
      db
        .prepare(`INSERT OR IGNORE INTO agents (id, agent_code, name, kind) VALUES (?1, ?2, ?3, ?4)`)
        .bind(crypto.randomUUID(), code, name, looksLikeBot(code, name) ? 'bot' : 'agent'),
    );
  }
  const firstSessionStmt = stmts.length;
  for (const s of toInsert) {
    const first = s.messages[0]!;
    const last = s.messages[s.messages.length - 1]!;
    stmts.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO chat_sessions (id, source, external_chat_id, agent_id, customer_ref, conversation_date, started_at, ended_at,
             language, message_count, agent_message_count, messages_json, content_hash, workspace, brand, channel, icx_team_id, customer_username)
           VALUES (?1, ?2, ?3, (SELECT id FROM agents WHERE agent_code = ?4), ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)`,
        )
        .bind(
          crypto.randomUUID(),
          source,
          s.chatId,
          s.agentCode,
          s.customerId ? await hashCustomerId(s.customerId, customerSalt) : null,
          businessDay(last.sentAt),
          first.sentAt,
          last.sentAt,
          s.language,
          s.messages.length,
          s.messages.filter((m) => m.sender === 'agent').length,
          s.json,
          s.hash,
          s.workspace ?? null,
          s.brand ?? null,
          s.channel ?? null,
          s.icxTeamId ?? null,
          s.customerName || customerUsernameFrom(s.messages) || null,
        ),
    );
  }
  const res = await trackedBatch(db, guard, stmts);
  toInsert.forEach((s, i) => {
    const changes = res[firstSessionStmt + i]?.meta.changes ?? 0;
    // 0 changes = another request stored the same chat a moment earlier.
    results.push(changes > 0 ? { index: s.index, chatId: s.chatId, status: 'inserted' } : { index: s.index, chatId: s.chatId, status: 'duplicate', reason: 'stored by a concurrent request' });
  });
  return results;
}
