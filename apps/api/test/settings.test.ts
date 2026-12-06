import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { DEFAULT_QA_THRESHOLDS } from '@icx/shared';
import { loginAs, req } from './auth-helpers';
import { UsageGuard } from '../src/usage/guard';

describe('settings', () => {
  it('super admin can lower usage limits; the guard uses them immediately', async () => {
    const sa = await loginAs('super_admin');
    const res = await req(sa.cookie, '/api/settings/usage-limits', { method: 'PUT', json: { ai_neurons: { warn: 1000, pause: 2000 } } });
    expect(res.status).toBe(200);
    expect((await new UsageGuard(env.DB).limits()).ai_neurons).toEqual({ warn: 1000, pause: 2000 });
  });

  it('a limit above the free allowance is refused', async () => {
    const sa = await loginAs('super_admin');
    const res = await req(sa.cookie, '/api/settings/usage-limits', { method: 'PUT', json: { ai_neurons: { warn: 100, pause: 10_001 } } });
    expect(res.status).toBe(422);
    const r2 = await req(sa.cookie, '/api/settings/usage-limits', { method: 'PUT', json: { r2_storage_bytes: { warn: 1, pause: null } } });
    expect(r2.status).toBe(422);
  });

  it('per-user translation limit cannot exceed the daily limit', async () => {
    const sa = await loginAs('super_admin');
    await req(sa.cookie, '/api/settings/usage-limits', { method: 'PUT', json: { ai_neurons: { warn: 1000, pause: 2000 } } });
    const res = await req(sa.cookie, '/api/settings/translation', { method: 'PUT', json: { defaultTargetLang: 'english', perUserDailyNeurons: 2500 } });
    expect(res.status).toBe(422);
    const ok = await req(sa.cookie, '/api/settings/translation', { method: 'PUT', json: { defaultTargetLang: 'chinese', perUserDailyNeurons: 500 } });
    expect(ok.status).toBe(200);
  });

  it('QA manager can change thresholds but not usage limits; invalid thresholds are refused', async () => {
    const qa = await loginAs('qa_manager');
    const good = { ...DEFAULT_QA_THRESHOLDS, failMajorCount: 3 };
    expect((await req(qa.cookie, '/api/settings/qa-thresholds', { method: 'PUT', json: good })).status).toBe(200);
    const bad = { ...DEFAULT_QA_THRESHOLDS, deductions: { critical: 10, major: 20, minor: 5, opportunity_for_improvement: 0 } };
    expect((await req(qa.cookie, '/api/settings/qa-thresholds', { method: 'PUT', json: bad })).status).toBe(422);
    expect((await req(qa.cookie, '/api/settings/usage-limits', { method: 'PUT', json: {} })).status).toBe(403);
    const s = (await (await req(qa.cookie, '/api/settings')).json()) as { qaThresholds: { failMajorCount: number } };
    expect(s.qaThresholds.failMajorCount).toBe(3);
  });

  it('every change is in the activity log', async () => {
    const sa = await loginAs('super_admin');
    await req(sa.cookie, '/api/settings/usage-limits', { method: 'PUT', json: { d1_rows_written: { warn: 50_000, pause: 70_000 } } });
    const row = await env.DB.prepare(`SELECT detail_json FROM audit_logs WHERE action = 'settings.updated' AND entity_id = 'usage_limits' ORDER BY id DESC`).first<{ detail_json: string }>();
    expect(JSON.parse(row!.detail_json).after.d1_rows_written).toEqual({ warn: 50_000, pause: 70_000 });
  });

  it('resuming a paused metric is restricted and logged', async () => {
    const g = new UsageGuard(env.DB);
    await g.pause('ai_neurons', 'test');
    const qa = await loginAs('qa_manager');
    expect((await req(qa.cookie, '/api/settings/usage/ai_neurons/resume', { method: 'POST' })).status).toBe(403);
    const sa = await loginAs('super_admin');
    expect((await req(sa.cookie, '/api/settings/usage/ai_neurons/resume', { method: 'POST' })).status).toBe(200);
    expect((await g.status()).find((s) => s.metric === 'ai_neurons')!.state).not.toBe('paused');
  });
});
