import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { issueToken, tokenLink } from '../auth/tokens';
import { applyNextMigration, migrationStatus } from '../db/migrate';
import { audit, auditStatement } from '../lib/audit';
import { timingSafeEqual } from '../lib/crypto';
import { HttpError, body } from '../lib/http';
import { publishRuleSet } from '../sop/publish';

/**
 * Browser-based setup (/setup page), protected by the SETUP_TOKEN secret and disabled when it is unset:
 *  - create / update the D1 tables (same d1_migrations record as `wrangler d1 migrations apply`)
 *  - create the first Super Admin (only while no active Super Admin exists)
 */
export const setupRoutes = new Hono<AppEnv>();

setupRoutes.use('*', async (c, next) => {
  const expected = c.env.SETUP_TOKEN;
  if (!expected || expected.length < 16) return c.json({ error: 'SETUP_DISABLED' }, 404);
  if (!timingSafeEqual(c.req.header('x-setup-token') ?? '', expected)) return c.json({ error: 'INVALID_SETUP_TOKEN' }, 403);
  await next();
});

setupRoutes.get('/status', async (c) => {
  const migrations = await migrationStatus(c.env.DB);
  let hasSuperAdmin = false;
  if (migrations.pending.length === 0) {
    hasSuperAdmin = Boolean(
      await c.env.DB.prepare(`SELECT 1 FROM users WHERE role = 'super_admin' AND status = 'active'`).first(),
    );
  }
  return c.json({ ...migrations, hasSuperAdmin });
});

setupRoutes.post('/migrate', async (c) => {
  const result = await applyNextMigration(c.env.DB);
  if (result.applied) await audit(c, 'database.migrate', 'migration', result.applied, {}, null);
  // A migration may change rules: rebuild the rule set the QA check uses (writes nothing if unchanged).
  if (result.applied && result.pending.length === 0) await publishRuleSet(c.env.DB, null);
  return c.json(result);
});

setupRoutes.post('/bootstrap-admin', async (c) => {
  const input = await body(
    c,
    z.object({ email: z.string().trim().toLowerCase().email().max(254), name: z.string().trim().min(1).max(100) }),
  );
  if ((await migrationStatus(c.env.DB)).pending.length > 0) throw new HttpError(409, 'DATABASE_NOT_INITIALIZED');
  if (await c.env.DB.prepare(`SELECT 1 FROM users WHERE role = 'super_admin' AND status = 'active'`).first()) {
    throw new HttpError(409, 'SUPER_ADMIN_EXISTS');
  }

  // Re-running before activation simply issues a fresh activation link for the same pending account.
  const existing = await c.env.DB.prepare(`SELECT id, role, status FROM users WHERE email = ?1`)
    .bind(input.email)
    .first<{ id: string; role: string; status: string }>();
  let userId: string;
  const stmts: D1PreparedStatement[] = [];
  if (existing) {
    if (existing.role !== 'super_admin' || existing.status !== 'pending') throw new HttpError(409, 'EMAIL_IN_USE');
    userId = existing.id;
  } else {
    userId = crypto.randomUUID();
    stmts.push(
      c.env.DB.prepare(`INSERT INTO users (id, email, name, role, status) VALUES (?1, ?2, ?3, 'super_admin', 'pending')`).bind(
        userId,
        input.email,
        input.name,
      ),
    );
  }
  const t = await issueToken(c.env.DB, userId, 'activate', null);
  stmts.push(...t.statements, auditStatement(c, 'setup.bootstrap_admin', 'user', userId, { email: input.email }, null));
  await c.env.DB.batch(stmts);
  return c.json({ activationLink: tokenLink(new URL(c.req.url).origin, 'activate', t.token), expiresAt: t.expiresAt });
});
