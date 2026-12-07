import { applyD1Migrations, env } from 'cloudflare:test';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
// Tests seed daily_stats themselves; the one-time rebuild after migration 0019 is tested on its own.
await env.DB.prepare(`DELETE FROM icx_state WHERE key = 'stats_rebuild_pending'`).run();
