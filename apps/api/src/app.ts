import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import type { AppEnv } from './env';
import { HOUSEKEEPING_SAMPLE_RATE, runHousekeeping } from './housekeeping';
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

app.notFound((c) => c.json({ error: 'NOT_FOUND' }, 404));
app.onError((err, c) => {
  console.error(JSON.stringify({ requestId: c.get('requestId'), error: err.message }));
  return c.json({ error: 'INTERNAL_ERROR', requestId: c.get('requestId') }, 500);
});
