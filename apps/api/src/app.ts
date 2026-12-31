import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import type { AppEnv } from './env';
import { requireAuth, requirePermission } from './auth/middleware';
import { authRoutes } from './auth/routes';
import { HOUSEKEEPING_SAMPLE_RATE, runHousekeeping } from './housekeeping';
import { HttpError } from './lib/http';
import { adminRoutes } from './routes/admin';
import { dashboardRoutes } from './routes/dashboard';
import { chatRoutes } from './routes/chats';
import { icxRoutes } from './routes/icx';
import { settingsRoutes } from './routes/settings';
import { orgRoutes } from './routes/org';
import { setupRoutes } from './routes/setup';
import { sopRoutes } from './routes/sop';
import { qaRoutes } from './routes/qa';
import { notifyRoutes } from './routes/notify';
import { tgHookRoutes } from './routes/tg-hook';
import { reportRoutes } from './routes/reports';
import { overviewRoutes } from './routes/overview';
import { translateRoutes } from './routes/translate';
import { UsageGuard } from './usage/guard';

import { DatabaseUpdateError, ensureDatabaseUpdated, runFollowUps } from './db/auto-update';

export const VERSION = '1.0.0';

export const app = new Hono<AppEnv>().basePath('/api');

app.use('*', secureHeaders());
app.use('*', async (c, next) => {
  c.set('requestId', crypto.randomUUID());
  await next();
  c.header('x-request-id', c.get('requestId'));
  c.header('cache-control', 'no-store');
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
// CSRF defence in depth (cookies are already SameSite=Strict): state-changing requests must be JSON.
app.use('*', async (c, next) => {
  const m = c.req.method;
  if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') {
    const ct = c.req.header('content-type') ?? '';
    // Requests signed with a Bearer key (the trigger Worker) carry no cookies, so CSRF does not apply.
    if ((c.req.header('authorization') ?? '').startsWith('Bearer ')) return next();
    // A body counts when a length above 0 is announced, or a body comes with a content type
    // (an empty POST without a content type has a non-null but empty body stream on Workers).
    const len = c.req.header('content-length');
    const hasBody = (len !== undefined && len !== '0') || (c.req.raw.body !== null && ct !== '');
    // File uploads send raw bytes; the custom header cannot be set by another site without CORS approval.
    const upload = c.req.header('x-icx-upload') === '1' && ct === 'application/octet-stream';
    if (hasBody && !upload && !ct.includes('application/json')) return c.json({ error: 'JSON_REQUIRED' }, 415);
  }
  await next();
});

let followUpsStarted = false;
// Database updates run by themselves after a deploy (no manual /setup step).
app.use('*', async (c, next) => {
  const path = new URL(c.req.url).pathname;
  if (path.startsWith('/api/setup') || path === '/api/health') return next();
  try {
    await ensureDatabaseUpdated(c.env.DB);
  } catch (e) {
    if (e instanceof DatabaseUpdateError) return c.json({ error: 'DATABASE_UPDATE_FAILED', detail: `${e.migration}: ${e.message}` }, 503);
    throw e;
  }
  // Follow-up work after an update runs after the response, once per server instance.
  if (!followUpsStarted) {
    followUpsStarted = true;
    try {
      c.executionCtx.waitUntil(runFollowUps(c.env.DB).catch(() => undefined));
    } catch {
      /* no execution context (tests): the trigger run does it */
    }
  }
  await next();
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
      auth: c.env.PASSWORD_PEPPER && c.env.PASSWORD_PEPPER.length >= 16 ? 'configured' : 'not_configured',
      time: new Date().toISOString(),
    },
    db === 'ok' ? 200 : 503,
  );
});

app.route('/setup', setupRoutes);
app.route('/auth', authRoutes);
app.route('/admin', adminRoutes);
app.route('/dashboard', dashboardRoutes);
app.route('/settings', settingsRoutes);
app.route('/icx', icxRoutes);
app.route('/chats', translateRoutes);
app.route('/chats', chatRoutes);
app.route('/sop', sopRoutes);
app.route('/qa', qaRoutes);
app.route('/reports/overview', overviewRoutes);
app.route('/reports', reportRoutes);
app.route('/notify', notifyRoutes);
app.route('/tg', tgHookRoutes);
app.route('/', orgRoutes);

/** Banner on every page: which free-tier metrics are in warning or paused state (states only). */
app.get('/usage/banner', requireAuth, async (c) => {
  const status = await new UsageGuard(c.env.DB).status();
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

/** Full figures for the Free-tier Usage page. */
app.get('/usage/status', requireAuth, requirePermission('usage.view'), async (c) => {
  const guard = new UsageGuard(c.env.DB);
  const [metrics, aiByFeature] = await Promise.all([guard.status(), guard.featureUsage()]);
  return c.json({ metrics, aiByFeature });
});

app.notFound((c) => c.json({ error: 'NOT_FOUND' }, 404));
app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json({ error: err.code, ...(err.detail !== undefined ? { detail: err.detail } : {}) }, err.status);
  }
  if (err.name === 'ZodError') return c.json({ error: 'VALIDATION_FAILED' }, 422);
  console.error(JSON.stringify({ requestId: c.get('requestId'), error: err.message, stack: err.stack }));
  // The Owner sees the reason, so a problem can be told and fixed without the server logs.
  const u = c.get('user') as { role?: string } | undefined;
  return c.json({ error: 'INTERNAL_ERROR', requestId: c.get('requestId'), ...(u?.role === 'super_admin' ? { detail: String(err.message).slice(0, 300) } : {}) }, 500);
});
