/**
 * Small clean-up jobs. On the Worker deployment they run from the daily cron; on Cloudflare Pages
 * (no cron support) they run opportunistically after roughly 1 in 50 API requests. Each run is a few
 * cheap DELETEs, well inside the 10 ms CPU budget.
 */
export const HOUSEKEEPING_SAMPLE_RATE = 0.02;

export async function runHousekeeping(db: D1Database, now: Date = new Date()): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM auth_sessions WHERE expires_at < ?1`).bind(now.toISOString()),
    db
      .prepare(`DELETE FROM usage_user_daily WHERE period < ?1`)
      .bind(new Date(now.getTime() - 35 * 86_400_000).toISOString().slice(0, 10)),
    db.prepare(`DELETE FROM icx_errors WHERE at < ?1`).bind(new Date(now.getTime() - 30 * 86_400_000).toISOString()),
    // Finished queue entries are only needed while a chat can still show up in a scan (overlap window <= 72 h).
    db.prepare(`DELETE FROM icx_queue WHERE status = 'done' AND updated_at < ?1`).bind(new Date(now.getTime() - 30 * 86_400_000).toISOString()),
  ]);
}
