import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, canonicalMessagesJson, messagesContentHash } from '@icx/shared';
import { insertSessionStatement, sampleMessages, seedTeamAndAgent } from './fixtures';

const DB = () => env.DB;

describe('migrations', () => {
  it('creates every table', async () => {
    const { results } = await DB()
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'd1_%' AND name <> '_cf_KV'`)
      .all<{ name: string }>();
    const names = results.map((r) => r.name).sort();
    expect(names).toEqual(
      [
        'agent_icx_teams', 'agent_team_history', 'agents', 'app_settings', 'audit_logs', 'auth_sessions', 'chat_sessions', 'daily_stats', 'files',
        'icx_daily_counts', 'icx_errors', 'icx_queue', 'icx_state', 'icx_sync_daily', 'icx_users', 'icx_workspace_state',
        'ai_finding_reviews', 'import_jobs', 'mapping_templates', 'media_texts', 'password_reset_requests', 'qa_findings', 'qa_reports', 'qa_reviews',
        'reset_tokens', 'role_permissions', 'rule_sets', 'sop_documents', 'sop_rules', 'sop_versions', 'teams',
        'translations', 'usage_counters', 'usage_feature_daily', 'usage_user_daily', 'users',
        'notify_settings', 'notify_targets', 'notify_topics', 'rule_subjects', 'finding_screenshots', 'finding_posts', 'tg_actions', 'notify_sheets', 'tg_seen', 'manual_findings',
      ].sort(),
    );
  });

  it('seeds role_permissions identical to the shared RBAC matrix', async () => {
    const { results } = await DB().prepare(`SELECT role, permission FROM role_permissions`).all<{ role: string; permission: string }>();
    const fromDb: Record<string, string[]> = {};
    for (const r of results) (fromDb[r.role] ??= []).push(r.permission);
    for (const [role, perms] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      expect(new Set(fromDb[role] ?? []), role).toEqual(new Set(perms));
    }
  });

  it('seeds default QA thresholds', async () => {
    const row = await DB().prepare(`SELECT value_json FROM app_settings WHERE key = 'qa_thresholds'`).first<{ value_json: string }>();
    expect(JSON.parse(row!.value_json).deductions.critical).toBe(40);
  });
});

describe('chat_sessions', () => {
  it('stores a 30-message session within the D1 write budget (<= 12 rows)', async () => {
    const { agentId } = await seedTeamAndAgent('w');
    const stmt = await insertSessionStatement({ id: 's-budget', externalId: 'C-budget', agentId });
    const res = await stmt.run();
    expect(res.meta.rows_written).toBeGreaterThan(0);
    expect(res.meta.rows_written).toBeLessThanOrEqual(12);
  });

  it('rejects a duplicate chat ID from the same source', async () => {
    const { agentId } = await seedTeamAndAgent('d');
    await (await insertSessionStatement({ id: 's-d1', externalId: 'C-dup', agentId })).run();
    await expect((await insertSessionStatement({ id: 's-d2', externalId: 'C-dup', agentId })).run()).rejects.toThrow(/UNIQUE/);
  });

  it('never allows the original messages or timestamps to change', async () => {
    const { agentId } = await seedTeamAndAgent('i');
    await (await insertSessionStatement({ id: 's-imm', externalId: 'C-imm', agentId })).run();
    await expect(
      DB().prepare(`UPDATE chat_sessions SET messages_json = '[]' WHERE id = 's-imm'`).run(),
    ).rejects.toThrow(/immutable/);
    await expect(
      DB().prepare(`UPDATE chat_sessions SET started_at = '2020-01-01T00:00:00Z' WHERE id = 's-imm'`).run(),
    ).rejects.toThrow(/immutable/);
    // QA results on the same row can be updated.
    await DB().prepare(`UPDATE chat_sessions SET qa_status = 'pass', qa_score = 100 WHERE id = 's-imm'`).run();
  });

  it('allows archiving (messages moved to R2) but nothing else', async () => {
    const { agentId } = await seedTeamAndAgent('a');
    await (await insertSessionStatement({ id: 's-arc', externalId: 'C-arc', agentId })).run();
    await expect(
      DB().prepare(`UPDATE chat_sessions SET messages_json = NULL WHERE id = 's-arc'`).run(),
    ).rejects.toThrow();
    await DB()
      .prepare(`UPDATE chat_sessions SET messages_json = NULL, archive_key = 'archive/2026-12-01.json.gz' WHERE id = 's-arc'`)
      .run();
  });

  it('content hash is stable and order-sensitive', async () => {
    const m = sampleMessages(4);
    expect(await messagesContentHash(m)).toBe(await messagesContentHash(JSON.parse(canonicalMessagesJson(m))));
    expect(await messagesContentHash([...m].reverse())).not.toBe(await messagesContentHash(m));
  });
});

describe('QA findings and reviews', () => {
  async function setupFinding(suffix: string) {
    const { agentId } = await seedTeamAndAgent(suffix);
    await (await insertSessionStatement({ id: `s-${suffix}`, externalId: `C-${suffix}`, agentId })).run();
    await DB().batch([
      DB().prepare(`INSERT INTO users (id, email, name, role, status) VALUES (?1, ?2, 'Reviewer', 'qa_reviewer', 'active')`).bind(`u-${suffix}`, `${suffix}@example.com`),
      DB().prepare(
        `INSERT INTO qa_findings (id, session_id, message_seq, rule_code, category, severity, finding_type, confidence, reason, rule_set_version)
         VALUES (?1, ?2, 2, 'SOP-TEST-001', 'missing_greeting', 'minor', 'confirmed', 1, 'No greeting', 1)`,
      ).bind(`f-${suffix}`, `s-${suffix}`),
    ]);
    return { findingId: `f-${suffix}`, sessionId: `s-${suffix}`, userId: `u-${suffix}` };
  }

  it('engine findings are read-only', async () => {
    const { findingId } = await setupFinding('ro');
    await expect(DB().prepare(`UPDATE qa_findings SET severity = 'critical' WHERE id = ?1`).bind(findingId).run()).rejects.toThrow(/read-only/);
  });

  it('unreviewed findings can be replaced on re-detection, reviewed ones cannot be deleted', async () => {
    const a = await setupFinding('rd');
    await DB().prepare(`DELETE FROM qa_findings WHERE id = ?1`).bind(a.findingId).run();

    const b = await setupFinding('rv');
    await DB()
      .prepare(`INSERT INTO qa_reviews (id, finding_id, session_id, reviewer_id, decision) VALUES ('r1', ?1, ?2, ?3, 'confirmed')`)
      .bind(b.findingId, b.sessionId, b.userId)
      .run();
    await expect(DB().prepare(`DELETE FROM qa_findings WHERE id = ?1`).bind(b.findingId).run()).rejects.toThrow(/reviewed/);
  });

  it('review history is append-only and overrides need a reason', async () => {
    const f = await setupFinding('ah');
    await DB()
      .prepare(`INSERT INTO qa_reviews (id, finding_id, session_id, reviewer_id, decision, comment) VALUES ('r2', ?1, ?2, ?3, 'commented', 'ok')`)
      .bind(f.findingId, f.sessionId, f.userId)
      .run();
    await expect(DB().prepare(`UPDATE qa_reviews SET comment = 'changed' WHERE id = 'r2'`).run()).rejects.toThrow(/append-only/);
    await expect(DB().prepare(`DELETE FROM qa_reviews WHERE id = 'r2'`).run()).rejects.toThrow(/append-only/);
    await expect(
      DB()
        .prepare(`INSERT INTO qa_reviews (id, session_id, reviewer_id, decision, new_status) VALUES ('r3', ?1, ?2, 'overridden', 'pass')`)
        .bind(f.sessionId, f.userId)
        .run(),
    ).rejects.toThrow(/CHECK/);
  });
});

describe('audit logs', () => {
  it('are append-only', async () => {
    await DB().prepare(`INSERT INTO audit_logs (actor_id, action, entity_type) VALUES (NULL, 'test', 'system')`).run();
    await expect(DB().prepare(`UPDATE audit_logs SET action = 'x'`).run()).rejects.toThrow(/append-only/);
    await expect(DB().prepare(`DELETE FROM audit_logs`).run()).rejects.toThrow(/append-only/);
  });
});

describe('SOP rules', () => {
  async function setupVersion() {
    await DB().batch([
      DB().prepare(`INSERT OR IGNORE INTO sop_documents (id, code, title) VALUES ('doc1', 'REFUND', 'Refund SOP')`),
      DB().prepare(
        `INSERT OR IGNORE INTO sop_versions (id, document_id, version_no, file_name, file_type, file_key, file_sha256, status)
         VALUES ('v1', 'doc1', 1, 'refund.pdf', 'pdf', 'sop/refund-v1.pdf', 'abc', 'active')`,
      ),
    ]);
  }

  it('an SOP-defined rule must cite its source excerpt', async () => {
    await setupVersion();
    await expect(
      DB()
        .prepare(
          `INSERT INTO sop_rules (id, rule_code, version_id, stable_key, title, category, default_severity)
           VALUES ('r1', 'SOP-REFUND-001', 'v1', 'k1', 'Refund period', 'wrong_information', 'major')`,
        )
        .run(),
    ).rejects.toThrow(/CHECK/);
  });

  it('a rule not defined in the SOP is capped at Minor', async () => {
    await expect(
      DB()
        .prepare(
          `INSERT INTO sop_rules (id, rule_code, stable_key, title, sop_defined, category, default_severity)
           VALUES ('r2', 'NDS-001', 'k2', 'Tone', 0, 'unprofessional_communication', 'major')`,
        )
        .run(),
    ).rejects.toThrow(/CHECK/);
    await DB()
      .prepare(
        `INSERT INTO sop_rules (id, rule_code, stable_key, title, sop_defined, category, default_severity)
         VALUES ('r3', 'NDS-002', 'k3', 'Tone', 0, 'unprofessional_communication', 'minor')`,
      )
      .run();
  });

  it('an approved rule needs an executable definition', async () => {
    await setupVersion();
    await expect(
      DB()
        .prepare(
          `INSERT INTO sop_rules (id, rule_code, version_id, stable_key, title, sop_excerpt, page, category, default_severity, status)
           VALUES ('r4', 'SOP-REFUND-002', 'v1', 'k4', 'Refund period', 'Refunds are processed within 7 business days.', 3, 'wrong_information', 'major', 'approved')`,
        )
        .run(),
    ).rejects.toThrow(/CHECK/);
  });

  it('only one active version per document', async () => {
    await setupVersion();
    await expect(
      DB()
        .prepare(
          `INSERT INTO sop_versions (id, document_id, version_no, file_name, file_type, file_key, file_sha256, status)
           VALUES ('v2', 'doc1', 2, 'refund2.pdf', 'pdf', 'sop/refund-v2.pdf', 'def', 'active')`,
        )
        .run(),
    ).rejects.toThrow(/UNIQUE/);
  });
});
