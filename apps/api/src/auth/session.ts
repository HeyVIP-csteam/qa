import { parseCurrencies } from './middleware';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { PERMISSIONS, type Permission, type Role } from '@icx/shared';
import type { AppEnv, AuthUser } from '../env';
import { randomToken, sha256Hex } from '../lib/crypto';

export const SESSION_COOKIE = 'icx_session';
export const SESSION_HOURS = 12;

export async function createSession(c: Context<AppEnv>, userId: string): Promise<void> {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_HOURS * 3_600_000);
  await c.env.DB.prepare(`INSERT INTO auth_sessions (id, user_id, expires_at, ip, user_agent) VALUES (?1, ?2, ?3, ?4, ?5)`)
    .bind(await sha256Hex(token), userId, expires.toISOString(), c.req.header('cf-connecting-ip') ?? null, (c.req.header('user-agent') ?? '').slice(0, 200))
    .run();
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Strict',
    path: '/',
    expires,
  });
}

export async function destroySession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.DB.prepare(`DELETE FROM auth_sessions WHERE id = ?1`).bind(await sha256Hex(token)).run();
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

export async function revokeAllSessions(db: D1Database, userId: string): Promise<D1PreparedStatement> {
  return db.prepare(`DELETE FROM auth_sessions WHERE user_id = ?1`).bind(userId);
}

export async function loadPermissions(db: D1Database, role: Role): Promise<Permission[]> {
  const { results } = await db.prepare(`SELECT permission FROM role_permissions WHERE role = ?1`).bind(role).all<{ permission: string }>();
  const known = new Set<string>(PERMISSIONS);
  return results.map((r) => r.permission).filter((p): p is Permission => known.has(p));
}

/** Resolve the signed-in user from the session cookie, or null. One indexed read + one small read. */
export async function currentUser(c: Context<AppEnv>): Promise<AuthUser | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.team_id, u.currencies
       FROM auth_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ?1 AND s.expires_at > ?2 AND u.status = 'active'`,
  )
    .bind(await sha256Hex(token), new Date().toISOString())
    .first<{ id: string; email: string; name: string; role: Role; team_id: string | null; currencies: string | null }>();
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    teamId: row.team_id,
    currencies: row.role === 'super_admin' ? null : parseCurrencies(row.currencies),
    permissions: await loadPermissions(c.env.DB, row.role),
  };
}
