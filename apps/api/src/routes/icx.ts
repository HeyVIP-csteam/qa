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
import { runSync } from '../icx/sync';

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
  const since = new Date(Date.now() - 13 * 86_400_000).toISOString().slice(0, 10);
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

/** Start the scan again from the newest chats (e.g. after changing statuses or the backfill window). */
admin.post('/rescan', async (c) => {
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM icx_workspace_state`),
    auditStatement(c, 'icx.rescan', 'setting', 'icx_reader'),
  ]);
  return c.json({ ok: true });
});

icxRoutes.route('/', admin);
