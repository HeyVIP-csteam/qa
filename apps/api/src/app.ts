import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import type { AppEnv } from './env';
import { HOUSEKEEPING_SAMPLE_RATE, runHousekeeping } from './housekeeping';
import { applyNextMigration, migrationStatus } from './db/migrate';
import { UsageGuard } from './usage/guard';

export const VERSION = '0.1.0';

export const app = new Hono<AppEnv>().basePath('/api');

app.use('*', secureHeaders());
app.use('*', async (c, next) => {
  c.set('requestId', crypto.randomUUID());
  await next();
  c.header('x-request-id', c.get('requestId'));
});
// Opportunistic housekeeping (Cloudflare Pages has no cron). Never blocks or fails the request.
app.use('*', async (c, next) => {
  await next();
  if (Math.random() >= HOUSEKEEPING_SAMPLE_RATE) return;
  try {
    c.executionCtx.waitUntil(runHousekeeping(c.env.DB).catch(() => undefined));
  } catch {
    // No execution context (e.g. unit tests calling app.request directly).
  }
});
app.use('*', (c, next) => {
  const allowed = (c.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowed.length === 0) return next();
  return cors({ origin: allowed, credentials: true })(c, next);
});

app.get('/health', async (c) => {
  let db: 'ok' | 'error' = 'ok';
  try {
    await c.env.DB.prepare('SELECT 1').first();
  } catch {
    db = 'error';
  }
  return c.json(
    {
      status: db === 'ok' ? 'ok' : 'degraded',
      version: VERSION,
      env: c.env.APP_ENV,
      plan: 'workers-free',
      db,
      translation: c.env.AI ? 'configured' : 'not_configured',
      time: new Date().toISOString(),
    },
    db === 'ok' ? 200 : 503,
  );
});

/**
 * Banner status for every page: which metrics are in warning or paused state.
 * Returns states only (no internal figures); the full usage page arrives with authentication (milestone 3).
 */
app.get('/usage/banner', async (c) => {
  const guard = new UsageGuard(c.env.DB);
  const status = await guard.status();
  return c.json({
    alerts: status
      .filter((s) => s.state !== 'ok')
      .map((s) => ({
        metric: s.metric,
        label: s.label,
        state: s.state,
        percent: Math.min(100, Math.round(((s.used + s.reserved) / (s.pause ?? s.freeAllowance)) * 100)),
        resetsAt: s.resetsAt,
      })),
  });
});

// ---------------------------------------------------------------- database setup
// Lets an administrator create/update the D1 tables from the browser (/setup) with no CLI.
// Protected by the SETUP_TOKEN secret; disabled entirely when that secret is not set.

function timingSafeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

app.use('/setup/*', async (c, next) => {
  const expected = c.env.SETUP_TOKEN;
  if (!expected || expected.length < 16) return c.json({ error: 'SETUP_DISABLED' }, 404);
  const given = c.req.header('x-setup-token') ?? '';
  if (!timingSafeEqual(given, expected)) return c.json({ error: 'INVALID_SETUP_TOKEN' }, 403);
  await next();
});

app.get('/setup/status', async (c) => c.json(await migrationStatus(c.env.DB)));

app.post('/setup/migrate', async (c) => {
  const result = await applyNextMigration(c.env.DB);
  if (result.applied) {
    await c.env.DB.prepare(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, ip) VALUES (NULL, 'database.migrate', 'migration', ?1, ?2)`,
    )
      .bind(result.applied, c.req.header('cf-connecting-ip') ?? null)
      .run();
  }
  return c.json(result);
});

app.notFound((c) => c.json({ error: 'NOT_FOUND' }, 404));
app.onError((err, c) => {
  console.error(JSON.stringify({ requestId: c.get('requestId'), error: err.message }));
  return c.json({ error: 'INTERNAL_ERROR', requestId: c.get('requestId') }, 500);
});
