/**
 * When ICX has a newer version of a chat that is already stored (more messages arrived after it was
 * read, or it is read again on purpose), the new version replaces the stored one and is checked again.
 * The only exception: a chat whose findings a person has already reviewed keeps its original, so the
 * review stays attached to what was reviewed.
 */
import { businessDay, customerUsernameFrom, type EngineFinding } from '@icx/shared';
import type { PreparedSession } from '../ingest/core';
import { statsStatement } from '../qa/run';

export type ReplaceOutcome = 'replaced' | 'kept_reviewed' | 'missing';

export async function replaceStoredChat(db: D1Database, source: string, s: PreparedSession): Promise<{ outcome: ReplaceOutcome; statements: D1PreparedStatement[] }> {
  const old = await db
    .prepare(
      `SELECT s.id, s.agent_id, COALESCE(s.team_id, a.team_id) AS team_id, s.conversation_date, s.qa_status, s.qa_score, a.kind
         FROM chat_sessions s JOIN agents a ON a.id = s.agent_id WHERE s.source = ?1 AND s.external_chat_id = ?2`,
    )
    .bind(source, s.chatId)
    .first<{ id: string; agent_id: string; team_id: string | null; conversation_date: string; qa_status: string; qa_score: number | null; kind: string }>();
  if (!old) return { outcome: 'missing', statements: [] };
  if (await db.prepare(`SELECT 1 FROM qa_reviews WHERE session_id = ?1 LIMIT 1`).bind(old.id).first()) return { outcome: 'kept_reviewed', statements: [] };

  const statements: D1PreparedStatement[] = [];
  if (old.qa_status !== 'pending' && old.kind !== 'bot') {
    const { results: findings } = await db
      .prepare(`SELECT severity, category, rule_code AS ruleCode, sop_defined FROM qa_findings WHERE session_id = ?1`)
      .bind(old.id)
      .all<{ severity: EngineFinding['severity']; category: string; ruleCode: string; sop_defined: number }>();
    statements.push(
      statsStatement(db, old, { status: old.qa_status, score: old.qa_score ?? 0, findings: findings.map((f) => ({ ...f, sopDefined: f.sop_defined === 1 })) }, -1),
    );
  }
  const first = s.messages[0]!;
  const last = s.messages[s.messages.length - 1]!;
  statements.push(
    db.prepare(`DELETE FROM ai_finding_reviews WHERE session_id = ?1`).bind(old.id),
    db.prepare(`DELETE FROM qa_findings WHERE session_id = ?1`).bind(old.id),
    db.prepare(`DELETE FROM translations WHERE session_id = ?1`).bind(old.id),
    db
      .prepare(
        `UPDATE chat_sessions SET messages_json = ?2, archive_key = NULL, content_hash = ?3, started_at = ?4, ended_at = ?5, conversation_date = ?6,
           language = ?7, message_count = ?8, agent_message_count = ?9, icx_team_id = COALESCE(?10, icx_team_id),
           brand = COALESCE(?11, brand), channel = COALESCE(?12, channel), customer_username = COALESCE(?13, customer_username), content_version = content_version + 1,
           qa_status = 'pending', qa_score = NULL, finding_count = 0, critical_count = 0, evaluated_at = NULL, sampled_for_review = 0
         WHERE id = ?1`,
      )
      .bind(
        old.id,
        s.json,
        s.hash,
        first.sentAt,
        last.sentAt,
        businessDay(last.sentAt),
        s.language,
        s.messages.length,
        s.messages.filter((m) => m.sender === 'agent').length,
        s.icxTeamId ?? null,
        s.brand ?? null,
        s.channel ?? null,
        s.customerName || customerUsernameFrom(s.messages) || null,
      ),
  );
  return { outcome: 'replaced', statements };
}

/** Same content: only fill in details that were missing when the chat was first read (team, brand, channel). */
export function fillDetailsStatement(db: D1Database, source: string, s: PreparedSession): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE chat_sessions SET icx_team_id = COALESCE(icx_team_id, ?3), brand = COALESCE(brand, ?4), channel = COALESCE(channel, ?5)
        WHERE source = ?1 AND external_chat_id = ?2`,
    )
    .bind(source, s.chatId, s.icxTeamId ?? null, s.brand ?? null, s.channel ?? null);
}
