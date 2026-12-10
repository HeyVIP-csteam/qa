import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { insertSessionStatement, seedTeamAndAgent } from './fixtures';
import { MIGRATIONS } from '../src/db/migrations.generated';

describe('greeting fix reaches stored chats in the background', () => {
  it('removes the greeting finding when the workflow welcomed the player', async () => {
    await seedTeamAndAgent('gr');
    const msgs = [
      { seq: 1, sender: 'customer', senderName: 'Customer', content: 'Sir usdt deposit problem solved', sentAt: '2026-12-10T01:11:00.000Z' },
      { seq: 3, sender: 'workflow', senderName: 'Workflow', content: '👋 Welcome to Crickex India Telegram Support! How may I assist you today?', sentAt: '2026-12-10T01:11:10.000Z' },
      { seq: 5, sender: 'agent', senderName: 'Akhila', content: 'Could you please tell me more about your query?', sentAt: '2026-12-10T01:11:30.000Z' },
    ];
    await env.DB.batch([
      await insertSessionStatement({ id: 'gr-1', externalId: 'GR-1', agentId: 'agent-gr', source: 'icx', messages: msgs as never }),
      env.DB.prepare(
        `INSERT INTO sop_rules (id, rule_code, stable_key, title, sop_defined, category, default_severity, rule_type, definition_json, status)
         VALUES ('gr-rule', 'SOP-F1-001', 'grk', 'Send a greeting / welcome message', 0, 'missing_greeting', 'minor', 'required_phrase', ?1, 'approved')`,
      ).bind(JSON.stringify({ phrases: ['hello', 'welcome'], scope: 'any' })),
      env.DB.prepare(`UPDATE chat_sessions SET qa_status = 'pass', rule_set_version = 1, finding_count = 1, channel = 'telegram' WHERE id = 'gr-1'`),
      env.DB.prepare(
        `INSERT INTO qa_findings (id, session_id, message_seq, rule_code, category, severity, finding_type, confidence, reason, rule_set_version)
         VALUES ('gr-f', 'gr-1', 5, 'SOP-F1-001', 'missing_greeting', 'minor', 'potential', 0.7, 'Required wording not found', 1)`,
      ),
    ]);
    // The update as it runs in production: migration 0054, then the rule set is published, then follow-ups.
    const m = MIGRATIONS.find((x) => x.name.startsWith('0054'))!;
    for (const sql of m.queries) await env.DB.prepare(sql).run();
    const { publishRuleSet } = await import('../src/sop/publish');
    await publishRuleSet(env.DB, null);
    const { runFollowUps } = await import('../src/db/auto-update');
    await env.DB.prepare(`DELETE FROM icx_state WHERE key = 'followups_lock'`).run();
    await runFollowUps(env.DB);
    const f = await env.DB.prepare(`SELECT rule_code FROM qa_findings WHERE session_id = 'gr-1'`).all<{ rule_code: string }>();
    expect(f.results.map((r) => r.rule_code)).not.toContain('SOP-F1-001');
  });
});
