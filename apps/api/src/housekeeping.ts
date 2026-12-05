/**
 * Small clean-up jobs. On the Worker deployment they run from the daily cron; on Cloudflare Pages
 * (no cron support) they run opportunistically after roughly 1 in 50 API requests. Each run is two
 * cheap DELETEs, well inside the 10 ms CPU budget.
 */
export const HOUSEKEEPING_SAMPLE_RATE = 0.02;

export async function runHousekeeping(db: D1Database, now: Date = new Date()): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM auth_sessions WHERE expires_at < ?1`).bind(now.toISOString()),
    db
      .prepare(`DELETE FROM usage_user_daily WHERE period < ?1`)
      .bind(new Date(now.getTime() - 35 * 86_400_000).toISOString().slice(0, 10)),
  ]);
}
