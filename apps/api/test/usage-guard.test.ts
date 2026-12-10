import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageGuard, nextReset } from '../src/usage/guard';
import { guardedTranslate } from '../src/usage/ai';
import { guardedR2Put } from '../src/usage/r2';
import { trackedBatch } from '../src/usage/d1';
import type { AiBinding } from '../src/env';

const fixedClock = () => new Date('2026-12-05T04:00:00Z');

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM usage_counters`),
    env.DB.prepare(`DELETE FROM usage_user_daily`),
    env.DB.prepare(`DELETE FROM files`),
    env.DB.prepare(`DELETE FROM app_settings WHERE key = 'usage_limits'`),
  ]);
});

async function setLimits(value: unknown) {
  await env.DB.prepare(`INSERT OR REPLACE INTO app_settings (key, value_json) VALUES ('usage_limits', ?1)`)
    .bind(JSON.stringify(value))
    .run();
}

describe('UsageGuard', () => {
  it('reserves within the limit and refuses beyond it', async () => {
    await setLimits({ ai_neurons: { warn: 30, pause: 50 } });
    const g = new UsageGuard(env.DB, fixedClock);
    const a = await g.reserve('ai_neurons', 30);
    expect(a.ok).toBe(true);
    const b = await g.reserve('ai_neurons', 30);
    expect(b.ok).toBe(false);
    if (!b.ok) {
      expect(b.code).toBe('USAGE_LIMIT_REACHED');
      expect(b.resetsAt).toBe('2026-12-06T00:00:00.000Z');
    }
    const c = await g.reserve('ai_neurons', 20);
    expect(c.ok).toBe(true);
  });

  it('ignores stored limits above the free allowance and keeps safe defaults', async () => {
    await setLimits({ ai_neurons: { warn: 100, pause: 50_000 } });
    const g = new UsageGuard(env.DB, fixedClock);
    const limits = await g.limits();
    expect(limits.ai_neurons.pause).toBe(9_000);
  });

  it('settles actual usage and releases unused reservations', async () => {
    await setLimits({ ai_neurons: { warn: 30, pause: 50 } });
    const g = new UsageGuard(env.DB, fixedClock);
    const r = await g.reserve('ai_neurons', 40);
    if (!r.ok) throw new Error('expected ok');
    await g.settle(r.reservation, 10);
    const s1 = (await g.status()).find((s) => s.metric === 'ai_neurons')!;
    expect(s1.used).toBe(10);
    expect(s1.reserved).toBe(0);
    const r2 = await g.reserve('ai_neurons', 40);
    if (!r2.ok) throw new Error('expected ok');
    await g.release(r2.reservation);
    const s2 = (await g.status()).find((s) => s.metric === 'ai_neurons')!;
    expect(s2.used).toBe(10);
    expect(s2.state).toBe('ok');
  });

  it('reports warn and paused states', async () => {
    await setLimits({ d1_rows_written: { warn: 10, pause: 20 } });
    const g = new UsageGuard(env.DB, fixedClock);
    await g.record('d1_rows_written', 12);
    expect((await g.status()).find((s) => s.metric === 'd1_rows_written')!.state).toBe('warn');
    await g.record('d1_rows_written', 10);
    expect((await g.status()).find((s) => s.metric === 'd1_rows_written')!.state).toBe('paused');
    expect(await g.canUse('d1_rows_written', 1)).toBe(false);
  });

  it('a manual pause blocks reservations until resumed', async () => {
    const g = new UsageGuard(env.DB, fixedClock);
    await g.pause('ai_neurons', 'test');
    expect((await g.reserve('ai_neurons', 1)).ok).toBe(false);
    await g.resume('ai_neurons');
    expect((await g.reserve('ai_neurons', 1)).ok).toBe(true);
  });

  it('enforces the per-user daily cap', async () => {
    const g = new UsageGuard(env.DB, fixedClock);
    expect((await g.reserve('ai_neurons', 15, { userId: 'u1', userDailyLimit: 20 })).ok).toBe(true);
    const r = await g.reserve('ai_neurons', 15, { userId: 'u1', userDailyLimit: 20 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('USER_LIMIT_REACHED');
    // Another user is unaffected.
    expect((await g.reserve('ai_neurons', 15, { userId: 'u2', userDailyLimit: 20 })).ok).toBe(true);
  });

  it('daily periods reset at 00:00 UTC (08:00 in Taipei)', () => {
    expect(nextReset('ai_neurons', new Date('2026-12-05T23:59:00Z'))).toBe('2026-12-06T00:00:00.000Z');
    expect(nextReset('r2_class_a_ops', new Date('2026-12-05T10:00:00Z'))).toBe('2027-01-01T00:00:00.000Z');
  });
});

describe('guardedTranslate', () => {
  const fakeAi = (impl?: () => Promise<unknown>): AiBinding & { run: ReturnType<typeof vi.fn> } => ({
    run: vi.fn(impl ?? (async () => ({ translated_text: 'Hello' }))),
  });

  it('translates and counts usage when within the limit', async () => {
    const ai = fakeAi();
    const g = new UsageGuard(env.DB, fixedClock);
    const out = await guardedTranslate(ai, g, { text: '您好', sourceLang: 'chinese', targetLang: 'english', userId: 'u1' });
    expect(out.status).toBe('translated');
    expect(ai.run).toHaveBeenCalledOnce();
    expect(ai.run.mock.calls[0]![0]).toBe('@cf/meta/m2m100-1.2b');
    const s = (await g.status()).find((x) => x.metric === 'ai_neurons')!;
    expect(s.used).toBeGreaterThan(0);
  });

  it('never calls Workers AI once the limit is reached', async () => {
    await setLimits({ ai_neurons: { warn: 0.1, pause: 0.2 } });
    const ai = fakeAi();
    const g = new UsageGuard(env.DB, fixedClock);
    const out = await guardedTranslate(ai, g, {
      text: 'A fairly long customer message that needs translation into another language.',
      sourceLang: 'english',
      targetLang: 'chinese',
      userId: 'u1',
    });
    expect(out.status).toBe('paused');
    expect(ai.run).not.toHaveBeenCalled();
  });

  it('pauses for the day when Cloudflare reports a quota error, with no fallback', async () => {
    const ai = fakeAi(async () => {
      throw new Error('4006: you have used up your daily free allocation of 10,000 neurons');
    });
    const g = new UsageGuard(env.DB, fixedClock);
    const out = await guardedTranslate(ai, g, { text: 'hello', sourceLang: 'english', targetLang: 'chinese', userId: 'u1' });
    expect(out).toEqual({ status: 'paused', reason: 'PROVIDER_QUOTA' });
    expect((await g.status()).find((x) => x.metric === 'ai_neurons')!.state).toBe('paused');
    const again = await guardedTranslate(ai, g, { text: 'hi', sourceLang: 'english', targetLang: 'chinese', userId: 'u1' });
    expect(again.status).toBe('paused');
    expect(ai.run).toHaveBeenCalledTimes(1);
  });

  it('reports unavailable (not a paid fallback) when no AI binding is configured', async () => {
    const g = new UsageGuard(env.DB, fixedClock);
    expect(await guardedTranslate(undefined, g, { text: 'x', sourceLang: 'english', targetLang: 'chinese', userId: 'u1' })).toEqual({
      status: 'unavailable',
      reason: 'AI_BINDING_MISSING',
    });
  });
});

describe('guardedR2Put', () => {
  it('stores files and tracks bytes and write operations', async () => {
    const g = new UsageGuard(env.DB);
    const out = await guardedR2Put(env.BUCKET, env.DB, g, { key: 'sop/a.txt', body: 'hello world', kind: 'sop_original' });
    expect(out).toEqual({ ok: true, key: 'sop/a.txt', size: 11 });
    expect(await (await env.BUCKET.get('sop/a.txt'))!.text()).toBe('hello world');
    const status = await g.status();
    expect(status.find((s) => s.metric === 'r2_storage_bytes')!.used).toBe(11);
    expect(status.find((s) => s.metric === 'r2_class_a_ops')!.used).toBe(1);
  });

  it('refuses uploads that would cross the storage limit, without touching R2', async () => {
    await setLimits({ r2_storage_bytes: { warn: 5, pause: 10 } });
    const g = new UsageGuard(env.DB);
    const out = await guardedR2Put(env.BUCKET, env.DB, g, { key: 'sop/big.txt', body: 'more than ten bytes', kind: 'sop_original' });
    expect(out.ok).toBe(false);
    expect(await env.BUCKET.head('sop/big.txt')).toBeNull();
  });
});

describe('trackedBatch', () => {
  it('records real D1 rows written', async () => {
    const g = new UsageGuard(env.DB);
    await trackedBatch(env.DB, g, [
      env.DB.prepare(`INSERT INTO teams (id, name) VALUES ('tb1', 'TB1')`),
      env.DB.prepare(`INSERT INTO teams (id, name) VALUES ('tb2', 'TB2')`),
    ]);
    const s = (await g.status()).find((x) => x.metric === 'd1_rows_written')!;
    expect(s.used).toBeGreaterThanOrEqual(2);
  });
});
