import { parseCurrencies } from './middleware';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { audit, auditStatement } from '../lib/audit';
import { decoySalt, hashDerivedKey, timingSafeEqual } from '../lib/crypto';
import { HttpError, body, nowIso } from '../lib/http';
import { mustUser, requireAuth } from './middleware';
import { createSession, currentUser, destroySession, revokeAllSessions } from './session';
import { findValidToken } from './tokens';

export const PBKDF2_ITERATIONS = 600_000;
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

const email = z.string().trim().toLowerCase().email().max(254);
const b64url = (min: number, max: number) =>
  z.string().min(min).max(max).regex(/^[A-Za-z0-9_-]+$/, 'must be base64url');
const derivedKey = b64url(40, 100);
const salt = b64url(16, 64);
const iterations = z.number().int().min(100_000).max(5_000_000);

function pepper(env: AppEnv['Bindings']): string {
  if (!env.PASSWORD_PEPPER || env.PASSWORD_PEPPER.length < 16) throw new HttpError(503, 'AUTH_NOT_CONFIGURED');
  return env.PASSWORD_PEPPER;
}

export const authRoutes = new Hono<AppEnv>();

/** Step 1 of login: the browser needs the user's salt to derive its key. Unknown e-mails get a stable decoy. */
authRoutes.post('/salt', async (c) => {
  const { email: e } = await body(c, z.object({ email }));
  const row = await c.env.DB.prepare(`SELECT pwd_salt, pwd_iterations FROM users WHERE email = ?1 AND pwd_hash IS NOT NULL`)
    .bind(e)
    .first<{ pwd_salt: string; pwd_iterations: number }>();
  if (row) return c.json({ salt: row.pwd_salt, iterations: row.pwd_iterations });
  return c.json({ salt: await decoySalt(e, pepper(c.env)), iterations: PBKDF2_ITERATIONS });
});

/** Step 2 of login: compare SHA-256(pepper || derivedKey) with the stored hash. */
authRoutes.post('/login', async (c) => {
  const input = await body(c, z.object({ email, derivedKey }));
  const p = pepper(c.env);
  const user = await c.env.DB.prepare(
    `SELECT id, pwd_hash, status, failed_logins, locked_until FROM users WHERE email = ?1`,
  )
    .bind(input.email)
    .first<{ id: string; pwd_hash: string | null; status: string; failed_logins: number; locked_until: string | null }>();

  const now = nowIso();
  if (user?.locked_until && user.locked_until > now) throw new HttpError(423, 'ACCOUNT_LOCKED', { until: user.locked_until });

  const ok = Boolean(user?.pwd_hash) && timingSafeEqual(await hashDerivedKey(input.derivedKey, p), user!.pwd_hash!);
  if (!user || !ok || user.status !== 'active') {
    if (user) {
      const failed = user.failed_logins + 1;
      const lock = failed >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null;
      await c.env.DB.batch([
        c.env.DB.prepare(`UPDATE users SET failed_logins = ?2, locked_until = ?3 WHERE id = ?1`).bind(
          user.id,
          lock ? 0 : failed,
          lock,
        ),
        auditStatement(c, lock ? 'auth.locked' : 'auth.login_failed', 'user', user.id, {}, user.id),
      ]);
    }
    throw new HttpError(401, 'INVALID_CREDENTIALS');
  }

  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ?2 WHERE id = ?1`).bind(user.id, now),
    auditStatement(c, 'auth.login', 'user', user.id, {}, user.id),
  ]);
  await createSession(c, user.id);
  return c.json({ user: await currentUserAfterLogin(c, user.id) });
});

async function currentUserAfterLogin(c: Parameters<typeof currentUser>[0], userId: string) {
  // The cookie is not readable in this same request, so load the profile directly.
  const row = await c.env.DB.prepare(`SELECT id, email, name, role, team_id, currencies FROM users WHERE id = ?1`)
    .bind(userId)
    .first<{ id: string; email: string; name: string; role: string; team_id: string | null; currencies: string | null }>();
  const perms = await c.env.DB.prepare(`SELECT permission FROM role_permissions WHERE role = ?1`).bind(row!.role).all<{ permission: string }>();
  return { id: row!.id, email: row!.email, name: row!.name, role: row!.role, teamId: row!.team_id, currencies: row!.role === 'super_admin' ? null : parseCurrencies(row!.currencies), permissions: perms.results.map((r) => r.permission) };
}

authRoutes.post('/logout', async (c) => {
  const user = await currentUser(c);
  await destroySession(c);
  if (user) await audit(c, 'auth.logout', 'user', user.id, {}, user.id);
  return c.json({ ok: true });
});

authRoutes.get('/me', requireAuth, (c) => c.json({ user: mustUser(c.get('user')) }));

/** Used by the activation / reset pages to show whose password is being set. */
authRoutes.post('/token-info', async (c) => {
  const { token } = await body(c, z.object({ token: z.string().min(20).max(200) }));
  const t = await findValidToken(c.env.DB, token);
  if (!t) throw new HttpError(404, 'TOKEN_INVALID_OR_EXPIRED');
  return c.json({ email: t.email, name: t.name, purpose: t.purpose, iterations: PBKDF2_ITERATIONS });
});

/** Activation and password reset: the browser generates a new salt and sends the derived key. */
authRoutes.post('/set-password', async (c) => {
  const input = await body(c, z.object({ token: z.string().min(20).max(200), salt, iterations, derivedKey }));
  const t = await findValidToken(c.env.DB, input.token);
  if (!t) throw new HttpError(404, 'TOKEN_INVALID_OR_EXPIRED');
  const hash = await hashDerivedKey(input.derivedKey, pepper(c.env));
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE users SET pwd_salt = ?2, pwd_hash = ?3, pwd_iterations = ?4, must_change_pwd = 0,
              status = CASE WHEN status = 'pending' THEN 'active' ELSE status END,
              failed_logins = 0, locked_until = NULL, updated_at = ?5
        WHERE id = ?1`,
    ).bind(t.userId, input.salt, hash, input.iterations, now),
    c.env.DB.prepare(`UPDATE reset_tokens SET used_at = ?2 WHERE token_hash = ?1`).bind(t.tokenHash, now),
    c.env.DB.prepare(`UPDATE password_reset_requests SET status = 'handled' WHERE email = ?1 AND status = 'open'`).bind(t.email),
    await revokeAllSessions(c.env.DB, t.userId),
    auditStatement(c, t.purpose === 'activate' ? 'auth.activated' : 'auth.password_reset', 'user', t.userId, {}, t.userId),
  ]);
  return c.json({ ok: true, email: t.email });
});

/** Signed-in users can change their own password. */
authRoutes.post('/change-password', requireAuth, async (c) => {
  const user = mustUser(c.get('user'));
  const input = await body(c, z.object({ currentDerivedKey: derivedKey, salt, iterations, derivedKey }));
  const p = pepper(c.env);
  const row = await c.env.DB.prepare(`SELECT pwd_hash FROM users WHERE id = ?1`).bind(user.id).first<{ pwd_hash: string | null }>();
  if (!row?.pwd_hash || !timingSafeEqual(await hashDerivedKey(input.currentDerivedKey, p), row.pwd_hash)) {
    throw new HttpError(401, 'INVALID_CREDENTIALS');
  }
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE users SET pwd_salt = ?2, pwd_hash = ?3, pwd_iterations = ?4, updated_at = ?5 WHERE id = ?1`).bind(
      user.id,
      input.salt,
      await hashDerivedKey(input.derivedKey, p),
      input.iterations,
      nowIso(),
    ),
    await revokeAllSessions(c.env.DB, user.id),
    auditStatement(c, 'auth.password_changed', 'user', user.id),
  ]);
  await createSession(c, user.id);
  return c.json({ ok: true });
});

/**
 * "Forgot password": the free plan has no e-mail sending, so this files a request that an
 * administrator handles by generating a reset link. Always answers the same way.
 */
authRoutes.post('/forgot', async (c) => {
  const { email: e } = await body(c, z.object({ email }));
  const exists = await c.env.DB.prepare(`SELECT 1 FROM users WHERE email = ?1 AND status <> 'disabled'`).bind(e).first();
  const open = await c.env.DB.prepare(`SELECT 1 FROM password_reset_requests WHERE email = ?1 AND status = 'open'`).bind(e).first();
  if (exists && !open) {
    await c.env.DB.prepare(`INSERT INTO password_reset_requests (id, email) VALUES (?1, ?2)`).bind(crypto.randomUUID(), e).run();
  }
  return c.json({ ok: true });
});
