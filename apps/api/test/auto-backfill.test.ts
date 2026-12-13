import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';

describe('missing chats are read again automatically', () => {
  it('starts a "read missing chats" job for days with missing agent chats', async () => {
    const { autoBackfillIfDue, getBackfill } = await import('../src/icx/sync');
    const now = Date.parse('2026-12-13T04:00:00Z');
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM icx_state WHERE key IN ('backfill_job', 'auto_backfill_at')`),
      env.DB.prepare(`INSERT OR REPLACE INTO icx_daily_counts (date, workspace_key, total, agent, bot, fetched_at) VALUES ('2026-12-10', 'INR', 500, 300, 200, '2099-01-01T00:00:00Z')`),
    ]);
    await autoBackfillIfDue(env.DB, now);
    const job = await getBackfill(env.DB);
    expect(job).not.toBeNull();
    expect(new Date(job!.fromMs + 8 * 3_600_000).toISOString().slice(0, 10)).toBe('2026-12-10');
    // Not again within 3 hours.
    await env.DB.prepare(`DELETE FROM icx_state WHERE key = 'backfill_job'`).run();
    await autoBackfillIfDue(env.DB, now + 3_600_000);
    expect(await getBackfill(env.DB)).toBeNull();
  });
});
