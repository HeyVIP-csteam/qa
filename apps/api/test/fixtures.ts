import { env } from 'cloudflare:test';
import { canonicalMessagesJson, messagesContentHash, type ChatMessage } from '@icx/shared';

export const db = () => env.DB;

export async function seedTeamAndAgent(suffix = '1') {
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO teams (id, name) VALUES (?1, ?2)`).bind(`team-${suffix}`, `Team ${suffix}`),
    env.DB.prepare(`INSERT OR IGNORE INTO agents (id, agent_code, name, team_id) VALUES (?1, ?2, ?3, ?4)`).bind(
      `agent-${suffix}`,
      `A${suffix}`,
      `Agent ${suffix}`,
      `team-${suffix}`,
    ),
  ]);
  return { teamId: `team-${suffix}`, agentId: `agent-${suffix}` };
}

export function sampleMessages(n = 30): ChatMessage[] {
  const base = Date.UTC(2026, 11, 1, 2, 0, 0);
  return Array.from({ length: n }, (_, i) => ({
    seq: i + 1,
    sender: i % 2 === 0 ? 'customer' : 'agent',
    senderName: i % 2 === 0 ? 'Customer' : 'Agent 1',
    content: i % 2 === 0 ? `Customer question number ${i + 1}?` : `Thank you, here is the answer to question ${i}.`,
    sentAt: new Date(base + i * 45_000).toISOString(),
  }));
}

export async function insertSessionStatement(opts: { id: string; externalId: string; agentId: string; messages?: ChatMessage[]; source?: string }) {
  const messages = opts.messages ?? sampleMessages();
  const json = canonicalMessagesJson(messages);
  const hash = await messagesContentHash(messages);
  const first = messages[0]!;
  const last = messages[messages.length - 1]!;
  return env.DB.prepare(
    `INSERT INTO chat_sessions (id, source, external_chat_id, agent_id, conversation_date, started_at, ended_at,
       message_count, agent_message_count, messages_json, content_hash)
     VALUES (?1, ?11, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
  ).bind(
    opts.id,
    opts.externalId,
    opts.agentId,
    first.sentAt.slice(0, 10),
    first.sentAt,
    last.sentAt,
    messages.length,
    messages.filter((m) => m.sender === 'agent').length,
    json,
    hash,
    opts.source ?? 'test',
  );
}
