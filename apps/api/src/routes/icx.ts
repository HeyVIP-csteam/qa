import { countBotChats } from '../qa/delete-bot-chats';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { mustUser, requireAuth, requirePermission } from '../auth/middleware';
import { auditStatement } from '../lib/audit';
import { randomToken, sha256Hex, timingSafeEqual } from '../lib/crypto';
import { HttpError, body } from '../lib/http';
import { getReaderConfig, readerConfigSchema } from '../icx/config';
import { probeConnection } from '../icx/probe';
import { STATE_KEYS, getState, openJson, sealJson, setStateStmt, type GenieCredentials } from '../icx/secrets';
import { BUSINESS_UTC_OFFSET_HOURS, businessDay } from '@icx/shared';
import { getBackfill, queueReread, runSync, saveBackfillStatement, MANUAL_CHATS_PER_RUN } from '../icx/sync';

/**
 * ICX connection (Administration > ICX Connection) and the run endpoint called every minute by the
 * small trigger Worker (Cloudflare Pages itself has no cron).
 */
export const icxRoutes = new Hono<AppEnv>();

/** The trigger Worker authenticates with the trigger key (Bearer), not a user session. */
export async function verifyTriggerKey(c: Context<AppEnv>): Promise<void> {
  const auth = c.req.header('authorization') ?? '';
  const key = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const stored = await getState(c.env.DB, STATE_KEYS.triggerKeyHash);
  if (!key || !stored || !timingSafeEqual(await sha256Hex(key), stored)) throw new HttpError(401, 'INVALID_TRIGGER_KEY');
}

/** Called by the trigger Worker every minute: read a batch of finished ICX chats. */
icxRoutes.post('/run', async (c) => {
  await verifyTriggerKey(c);
  await c.env.DB.batch([setStateStmt(c.env.DB, STATE_KEYS.lastTriggerAt, new Date().toISOString())]);
  const result = await runSync(c.env);
  return c.json(result);
});

const admin = new Hono<AppEnv>();
admin.use('*', requireAuth, requirePermission('integrations.manage'));

admin.get('/config', async (c) => {
  const db = c.env.DB;
  const [config, credsSealed, trigger, lastTrigger, blocked, lastTestOk] = await Promise.all([
    getReaderConfig(db),
    getState(db, STATE_KEYS.credentials),
    getState(db, STATE_KEYS.triggerKeyHash),
    getState(db, STATE_KEYS.lastTriggerAt),
    getState(db, STATE_KEYS.loginBlockedUntil),
    getState(db, STATE_KEYS.lastTestOkAt),
  ]);
  const creds = await openJson<GenieCredentials>(c.env.PASSWORD_PEPPER, credsSealed);
  return c.json({
    config,
    account: creds ? { email: creds.email, hasPassword: !!creds.password } : null,
    accountUnreadable: !!credsSealed && !creds,
    triggerConfigured: !!trigger,
    lastTriggerAt: lastTrigger,
    lastTestOkAt: lastTestOk,
    loginBlockedUntil: blocked && Number(blocked) > Date.now() ? new Date(Number(blocked)).toISOString() : null,
    serverConfigured: !!(c.env.PASSWORD_PEPPER && c.env.PASSWORD_PEPPER.length >= 16 && c.env.CUSTOMER_ID_SALT),
  });
});

admin.put('/config', async (c) => {
  const input = await body(c, readerConfigSchema);
  const keys = input.workspaces.map((w) => w.key);
  if (new Set(keys).size !== keys.length) throw new HttpError(422, 'DUPLICATE_WORKSPACE');
  const user = mustUser(c.get('user'));
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO app_settings (key, value_json, updated_by, updated_at) VALUES ('icx_reader', ?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    ).bind(JSON.stringify(input), user.id),
    auditStatement(c, 'icx.config_updated', 'setting', 'icx_reader', input),
  ]);
  return c.json({ config: input });
});

admin.put('/account', async (c) => {
  const input = await body(c, z.object({ email: z.string().trim().toLowerCase().email().max(200), password: z.string().min(1).max(200) }));
  const sealed = await sealJson(c.env.PASSWORD_PEPPER, input satisfies GenieCredentials);
  await c.env.DB.batch([
    setStateStmt(c.env.DB, STATE_KEYS.credentials, sealed),
    c.env.DB.prepare(`DELETE FROM icx_state WHERE key IN (?1, ?2, ?3)`).bind(STATE_KEYS.token, STATE_KEYS.loginBlockedUntil, STATE_KEYS.lastTestOkAt),
    auditStatement(c, 'icx.account_set', 'setting', 'icx_account', { email: input.email }),
  ]);
  return c.json({ ok: true });
});

admin.delete('/account', async (c) => {
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM icx_state WHERE key IN (?1, ?2, ?3)`).bind(STATE_KEYS.credentials, STATE_KEYS.token, STATE_KEYS.loginBlockedUntil),
    auditStatement(c, 'icx.account_removed', 'setting', 'icx_account'),
  ]);
  return c.json({ ok: true });
});

/** Bot-only chats stored, and whether "Delete all bot-only chats" is running (with how many are done). */
admin.get('/bot-chats', async (c) => {
  const db = c.env.DB;
  const [count, job] = await Promise.all([countBotChats(db), db.prepare(`SELECT value FROM icx_state WHERE key = 'delete_bot_chats'`).first<{ value: string }>()]);
  return c.json({ count, deleting: !!job, deleted: job ? Number(job.value) || 0 : 0 });
});

admin.post('/bot-chats/delete', async (c) => {
  const db = c.env.DB;
  const count = await countBotChats(db);
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO icx_state (key, value) VALUES ('delete_bot_chats', '0')`),
    auditStatement(c, 'chat.bot_only_deleted', 'chat_session', 'bot-only', { count }),
  ]);
  return c.json({ count, deleting: true });
});

admin.post('/test', async (c) => {
  const hasAccount = await getState(c.env.DB, STATE_KEYS.credentials);
  if (!hasAccount) throw new HttpError(409, 'ICX_ACCOUNT_NOT_SET');
  const result = await probeConnection(c.env);
  const ok = result.login.ok && result.workspaces.length > 0 && result.workspaces.every((w) => w.ok);
  await c.env.DB.batch([
    ok ? setStateStmt(c.env.DB, STATE_KEYS.lastTestOkAt, new Date().toISOString()) : c.env.DB.prepare(`DELETE FROM icx_state WHERE key = ?1`).bind(STATE_KEYS.lastTestOkAt),
    auditStatement(c, 'icx.connection_tested', 'setting', 'icx_account', { login: result.login.ok, ok }),
  ]);
  return c.json(result);
});

admin.post('/sync', async (c) => {
  const result = await runSync(c.env, { manual: true });
  return c.json(result);
});

admin.post('/trigger-key', async (c) => {
  const key = `icxrun_${randomToken(32)}`;
  await c.env.DB.batch([
    setStateStmt(c.env.DB, STATE_KEYS.triggerKeyHash, await sha256Hex(key)),
    auditStatement(c, 'icx.trigger_key_created', 'setting', 'icx_trigger'),
  ]);
  // Shown once; only its hash is stored.
  return c.json({ key }, 201);
});

admin.get('/status', async (c) => {
  const db = c.env.DB;
  const since = businessDay(Date.now() - 13 * 86_400_000);
  const [queue, days, ws, errors, failed] = await db.batch([
    db.prepare(`SELECT status, COUNT(*) AS n FROM icx_queue GROUP BY status`),
    db.prepare(`SELECT date, runs, listed, queued, stored, duplicates, conflicts, failed, icx_requests AS icxRequests, last_run_at AS lastRunAt FROM icx_sync_daily WHERE date >= ?1 ORDER BY date DESC`).bind(since),
    db.prepare(`SELECT workspace_id AS workspaceId, high_water_ms AS highWaterMs, scan_offset AS scanOffset, last_list_at AS lastListAt, last_ok_at AS lastOkAt, last_error AS lastError, last_error_at AS lastErrorAt FROM icx_workspace_state`),
    db.prepare(`SELECT id, session_id AS sessionId, workspace_key AS workspace, kind, reason, at FROM icx_errors ORDER BY id DESC LIMIT 30`),
    db.prepare(`SELECT session_id AS sessionId, workspace_key AS workspace, attempts, last_error AS lastError, updated_at AS updatedAt FROM icx_queue WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 30`),
  ]);
  const counts: Record<string, number> = { pending: 0, done: 0, failed: 0 };
  for (const r of queue!.results as { status: string; n: number }[]) counts[r.status] = r.n;
  const total = await db.prepare(`SELECT COUNT(*) AS n FROM chat_sessions WHERE source = 'icx'`).first<{ n: number }>();
  return c.json({ queue: counts, storedTotal: total?.n ?? 0, days: days!.results, workspaces: ws!.results, errors: errors!.results, failed: failed!.results });
});

admin.post('/queue/retry-failed', async (c) => {
  const r = await c.env.DB.prepare(`UPDATE icx_queue SET status = 'pending', attempts = 0, next_try_ms = 0, last_error = NULL WHERE status = 'failed'`).run();
  await c.env.DB.batch([auditStatement(c, 'icx.retry_failed', 'setting', 'icx_queue', { count: r.meta.changes })]);
  return c.json({ retried: r.meta.changes });
});

/** Reading progress (the pop-up while chats are being read). */
admin.get('/progress', async (c) => {
  const db = c.env.DB;
  const [config, perWs, today, lock, job] = await Promise.all([
    getReaderConfig(db),
    db
      .prepare(
        `SELECT workspace_key AS workspace, COUNT(*) AS waiting, MIN(activity_ms) AS oldestMs, MAX(activity_ms) AS newestMs
           FROM icx_queue WHERE status = 'pending' GROUP BY workspace_key ORDER BY workspace_key`,
      )
      .all<{ workspace: string; waiting: number; oldestMs: number; newestMs: number }>(),
    db.prepare(`SELECT stored, last_run_at AS lastRunAt FROM icx_sync_daily WHERE date = ?1`).bind(businessDay()).first<{ stored: number; lastRunAt: string }>(),
    db.prepare(`SELECT value FROM icx_state WHERE key = ?1`).bind(STATE_KEYS.lock).first<{ value: string }>(),
    getBackfill(db),
  ]);
  const doneToday = await db
    .prepare(`SELECT workspace_key AS workspace, COUNT(*) AS n FROM icx_queue WHERE status = 'done' AND updated_at >= ?1 GROUP BY workspace_key`)
    .bind(new Date(Date.parse(`${businessDay()}T00:00:00Z`) - BUSINESS_UTC_OFFSET_HOURS * 3_600_000).toISOString())
    .all<{ workspace: string; n: number }>();
  const done = new Map(doneToday.results.map((r) => [r.workspace, r.n]));
  const keys = [...new Set([...perWs.results.map((r) => r.workspace), ...done.keys()])].sort();
  return c.json({
    autoReading: config.enabled,
    chatsPerRun: config.sessionsPerRun,
    manualChatsPerRun: Math.max(config.sessionsPerRun, MANUAL_CHATS_PER_RUN),
    running: Number(lock?.value ?? 0) > Date.now(),
    storedToday: today?.stored ?? 0,
    lastRunAt: today?.lastRunAt ?? null,
    workspaces: keys.map((k) => {
      const w = perWs.results.find((r) => r.workspace === k);
      return { workspace: k, waiting: w?.waiting ?? 0, readToday: done.get(k) ?? 0, oldestMs: w?.oldestMs ?? null, newestMs: w?.newestMs ?? null };
    }),
    waiting: perWs.results.reduce((n, r) => n + r.waiting, 0),
    pastPeriod: job
      ? {
          fromMs: job.fromMs,
          toMs: job.toMs,
          queued: job.queued,
          alreadyHad: job.alreadyHad ?? 0,
          reachedMs: job.reachedMs ?? null,
          paused: !!job.pausedAt,
          workspacesLeft: job.workspaces.map((w) => w.key),
        }
      : null,
  });
});

/** "Read again": the latest N stored chats are read from ICX again (newer versions replace the stored ones). */
admin.post('/reread', async (c) => {
  const { count } = await body(c, z.object({ count: z.number().int().min(1).max(500) }));
  const n = await queueReread(c.env.DB, count);
  await c.env.DB.batch([auditStatement(c, 'icx.read_again', 'setting', 'icx_queue', { count: n })]);
  return c.json({ queued: n });
});

/** "Read a past period" (times in GMT+8): finished chats whose last activity is inside it are queued. */
admin.post('/backfill', async (c) => {
  const input = await body(
    c,
    z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
    }),
  );
  const off = BUSINESS_UTC_OFFSET_HOURS * 3_600_000;
  const fromMs = Date.parse(`${input.from}:00Z`) - off;
  const toMs = Date.parse(`${input.to}:59.999Z`) - off;
  if (!(toMs > fromMs) || toMs - fromMs > 7 * 86_400_000) throw new HttpError(422, 'PERIOD_INVALID');
  const config = await getReaderConfig(c.env.DB);
  const job = { workspaces: config.workspaces.filter((w) => w.enabled).map((w) => ({ id: w.id, key: w.key, offset: 0 })), fromMs, toMs, queued: 0, startedAt: new Date().toISOString() };
  await c.env.DB.batch([saveBackfillStatement(c.env.DB, job), auditStatement(c, 'icx.read_past_period', 'setting', 'icx_queue', { from: input.from, to: input.to })]);
  return c.json({ ok: true });
});

admin.delete('/backfill', async (c) => {
  await c.env.DB.batch([saveBackfillStatement(c.env.DB, null)]);
  return c.json({ ok: true });
});

/** Start the scan again from the newest chats (e.g. after changing statuses or the backfill window). */
admin.post('/rescan', async (c) => {
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM icx_workspace_state`),
    auditStatement(c, 'icx.rescan', 'setting', 'icx_reader'),
  ]);
  return c.json({ ok: true });
});

icxRoutes.route('/', admin);
