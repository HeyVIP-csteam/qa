import { Hono } from 'hono';
import { z } from 'zod';
import { ACTIVE_ROLES, ASSIGNABLE_ROLES, PERMISSIONS, ROLES, type Permission, type Role } from '@icx/shared';
import type { AppEnv, AuthUser } from '../env';
import { currencyScope, mustUser, parseCurrencies, requireAuth, requirePermission } from '../auth/middleware';
import { getReaderConfig } from '../icx/config';
import { revokeAllSessions } from '../auth/session';
import { issueToken, tokenLink } from '../auth/tokens';
import { auditStatement } from '../lib/audit';
import { HttpError, body, nowIso } from '../lib/http';

export const adminRoutes = new Hono<AppEnv>();
adminRoutes.use('*', requireAuth);

const roleSchema = z.enum(ROLES);
/** Currencies an account may see (INR, PKR …). null = all (only for existing accounts / the owner). */
const currenciesSchema = z.array(z.string().trim().toUpperCase().min(1).max(16)).max(10).nullable().optional();

/**
 * Check the currencies given to an account: known currencies only, and someone limited to some
 * currencies cannot give others more than they have. Returns the value to store (JSON or null).
 */
async function checkCurrencies(db: D1Database, actor: AuthUser, list: string[] | null): Promise<string | null> {
  const mine = currencyScope(actor);
  if (list === null) {
    if (mine) throw new HttpError(403, 'CURRENCY_NOT_ALLOWED');
    return null;
  }
  const known = (await getReaderConfig(db)).workspaces.map((w) => w.key.toUpperCase());
  const uniq = [...new Set(list)];
  if (uniq.length === 0) throw new HttpError(422, 'CURRENCY_REQUIRED');
  if (uniq.some((c) => !known.includes(c))) throw new HttpError(422, 'CURRENCY_UNKNOWN');
  if (mine && uniq.some((c) => !mine.includes(c))) throw new HttpError(403, 'CURRENCY_NOT_ALLOWED');
  return JSON.stringify(uniq.sort());
}

/** Only the Owner (super_admin) may create, edit or reset another Super Admin, or grant that role. */
function assertCanManage(actor: AuthUser, targetRole: Role | null, newRole?: Role) {
  if (actor.role === 'super_admin') return;
  if (targetRole === 'super_admin' || newRole === 'super_admin') throw new HttpError(403, 'SUPER_ADMIN_ONLY');
}

async function activeSuperAdmins(db: D1Database): Promise<number> {
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'super_admin' AND status = 'active'`).first<{ n: number }>();
  return r?.n ?? 0;
}

// ---------------------------------------------------------------- users
adminRoutes.get('/users', requirePermission('users.manage'), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.team_id AS teamId, t.name AS teamName, u.status, u.currencies,
            u.last_login_at AS lastLoginAt, u.created_at AS createdAt,
            CASE WHEN u.locked_until > ?1 THEN 1 ELSE 0 END AS locked
       FROM users u LEFT JOIN teams t ON t.id = u.team_id
      WHERE u.id <> 'user-telegram' -- the account Telegram withdrawals are recorded under
      ORDER BY u.status = 'disabled', u.name`,
  )
    .bind(nowIso())
    .all<Record<string, unknown> & { role: string; currencies: string | null }>();
  return c.json({
    users: results.map((u) => ({ ...u, currencies: u.role === 'super_admin' ? null : parseCurrencies(u.currencies) })),
    currencyChoices: (await getReaderConfig(c.env.DB)).workspaces.map((w) => w.key.toUpperCase()).filter((k) => {
      const mine = currencyScope(mustUser(c.get('user')));
      return !mine || mine.includes(k);
    }),
  });
});

const teamIdSchema = z.string().min(1).max(64).nullable().optional();

adminRoutes.post('/users', requirePermission('users.manage'), async (c) => {
  const actor = mustUser(c.get('user'));
  const input = await body(
    c,
    z.object({
      email: z.string().trim().toLowerCase().email().max(254),
      name: z.string().trim().min(1).max(100),
      role: z.enum(ASSIGNABLE_ROLES),
      teamId: teamIdSchema,
      /** Required for a new account: which currencies it may see. */
      currencies: z.array(z.string().trim().toUpperCase().min(1).max(16)).min(1).max(10),
    }),
  );
  assertCanManage(actor, null, input.role);
  const currencies = await checkCurrencies(c.env.DB, actor, input.currencies);
  if (input.role === 'team_leader' && !input.teamId) throw new HttpError(422, 'TEAM_REQUIRED_FOR_TEAM_LEADER');
  if (input.teamId && !(await c.env.DB.prepare(`SELECT 1 FROM teams WHERE id = ?1`).bind(input.teamId).first())) {
    throw new HttpError(422, 'TEAM_NOT_FOUND');
  }
  if (await c.env.DB.prepare(`SELECT 1 FROM users WHERE email = ?1`).bind(input.email).first()) throw new HttpError(409, 'EMAIL_IN_USE');

  const id = crypto.randomUUID();
  const t = await issueToken(c.env.DB, id, 'activate', actor.id);
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO users (id, email, name, role, team_id, status, currencies) VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6)`).bind(
      id,
      input.email,
      input.name,
      input.role,
      input.teamId ?? null,
      currencies,
    ),
    ...t.statements,
    auditStatement(c, 'user.created', 'user', id, { email: input.email, role: input.role, teamId: input.teamId ?? null, currencies: input.currencies }),
  ]);
  return c.json({ id, activationLink: tokenLink(new URL(c.req.url).origin, 'activate', t.token), expiresAt: t.expiresAt }, 201);
});

adminRoutes.patch('/users/:id', requirePermission('users.manage'), async (c) => {
  const actor = mustUser(c.get('user'));
  const id = c.req.param('id');
  const input = await body(
    c,
    z.object({
      name: z.string().trim().min(1).max(100).optional(),
      role: roleSchema.optional(),
      teamId: teamIdSchema,
      status: z.enum(['active', 'disabled']).optional(),
      currencies: currenciesSchema,
    }),
  );
  const target = await c.env.DB.prepare(`SELECT id, role, team_id, status, name, currencies FROM users WHERE id = ?1`)
    .bind(id)
    .first<{ id: string; role: Role; team_id: string | null; status: string; name: string; currencies: string | null }>();
  if (!target) throw new HttpError(404, 'USER_NOT_FOUND');
  assertCanManage(actor, target.role, input.role);
  // Owner is never given to anyone, and retired roles are not assigned any more.
  if (input.role && input.role !== target.role && !(ASSIGNABLE_ROLES as readonly Role[]).includes(input.role)) throw new HttpError(422, 'ROLE_NOT_ASSIGNABLE');

  if (id === actor.id && ((input.role && input.role !== actor.role) || input.status === 'disabled')) {
    throw new HttpError(409, 'CANNOT_CHANGE_OWN_ROLE_OR_STATUS');
  }
  const losesSuperAdmin =
    target.role === 'super_admin' && target.status === 'active' && ((input.role && input.role !== 'super_admin') || input.status === 'disabled');
  if (losesSuperAdmin && (await activeSuperAdmins(c.env.DB)) <= 1) throw new HttpError(409, 'LAST_SUPER_ADMIN');

  const role = input.role ?? target.role;
  const teamId = input.teamId === undefined ? target.team_id : input.teamId;
  if (role === 'team_leader' && !teamId) throw new HttpError(422, 'TEAM_REQUIRED_FOR_TEAM_LEADER');
  if (teamId && teamId !== target.team_id && !(await c.env.DB.prepare(`SELECT 1 FROM teams WHERE id = ?1`).bind(teamId).first())) {
    throw new HttpError(422, 'TEAM_NOT_FOUND');
  }
  if (input.status === 'active' && target.status === 'pending') throw new HttpError(409, 'USER_NOT_ACTIVATED');
  // The owner always sees every currency.
  const currencies =
    role === 'super_admin' ? null : input.currencies === undefined ? target.currencies : await checkCurrencies(c.env.DB, actor, input.currencies);

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(`UPDATE users SET name = ?2, role = ?3, team_id = ?4, status = ?5, updated_at = ?6, currencies = ?7 WHERE id = ?1`).bind(
      id,
      input.name ?? target.name,
      role,
      teamId ?? null,
      input.status ?? target.status,
      nowIso(),
      currencies,
    ),
    auditStatement(c, 'user.updated', 'user', id, {
      before: { name: target.name, role: target.role, teamId: target.team_id, status: target.status, currencies: parseCurrencies(target.currencies) },
      after: input,
    }),
  ];
  if (input.status === 'disabled' || (input.role && input.role !== target.role)) stmts.push(await revokeAllSessions(c.env.DB, id));
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

/** Password reset or (for accounts not yet activated) a fresh activation link. Shared via an internal channel. */
adminRoutes.post('/users/:id/reset-link', requirePermission('users.manage'), async (c) => {
  const actor = mustUser(c.get('user'));
  const id = c.req.param('id');
  const target = await c.env.DB.prepare(`SELECT id, role, status, email FROM users WHERE id = ?1`)
    .bind(id)
    .first<{ id: string; role: Role; status: string; email: string }>();
  if (!target) throw new HttpError(404, 'USER_NOT_FOUND');
  assertCanManage(actor, target.role);
  if (target.status === 'disabled') throw new HttpError(409, 'USER_DISABLED');
  const purpose = target.status === 'pending' ? 'activate' : 'reset';
  const t = await issueToken(c.env.DB, id, purpose, actor.id);
  await c.env.DB.batch([
    ...t.statements,
    c.env.DB.prepare(`UPDATE password_reset_requests SET status = 'handled', handled_by = ?2 WHERE email = ?1 AND status = 'open'`).bind(
      target.email,
      actor.id,
    ),
    auditStatement(c, purpose === 'activate' ? 'user.activation_link' : 'user.reset_link', 'user', id),
  ]);
  return c.json({ purpose, link: tokenLink(new URL(c.req.url).origin, purpose, t.token), expiresAt: t.expiresAt });
});

adminRoutes.get('/reset-requests', requirePermission('users.manage'), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT r.id, r.email, r.created_at AS createdAt, u.id AS userId, u.name, u.role
       FROM password_reset_requests r LEFT JOIN users u ON u.email = r.email
      WHERE r.status = 'open' ORDER BY r.created_at`,
  ).all();
  return c.json({ requests: results });
});

adminRoutes.post('/reset-requests/:id/dismiss', requirePermission('users.manage'), async (c) => {
  const actor = mustUser(c.get('user'));
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE password_reset_requests SET status = 'dismissed', handled_by = ?2 WHERE id = ?1`).bind(c.req.param('id'), actor.id),
    auditStatement(c, 'user.reset_request_dismissed', 'reset_request', c.req.param('id')),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- permissions
adminRoutes.get('/permissions', requirePermission('permissions.manage'), async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT role, permission FROM role_permissions`).all<{ role: Role; permission: Permission }>();
  const matrix = Object.fromEntries(ACTIVE_ROLES.map((r) => [r, [] as Permission[]])) as Partial<Record<Role, Permission[]>>;
  for (const r of results) if ((PERMISSIONS as readonly string[]).includes(r.permission)) matrix[r.role]?.push(r.permission);
  return c.json({ roles: ACTIVE_ROLES, permissions: PERMISSIONS, matrix });
});

/** Permissions a Super Admin can never lose (otherwise nobody could manage the system). */
const LOCKED_SUPER_ADMIN_PERMISSIONS: Permission[] = ['permissions.manage', 'users.manage'];

adminRoutes.put('/permissions/:role', requirePermission('permissions.manage'), async (c) => {
  const role = z.enum(ACTIVE_ROLES).parse(c.req.param('role'));
  const { permissions } = await body(c, z.object({ permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length) }));
  const next = [...new Set(permissions)];
  if (role === 'super_admin' && LOCKED_SUPER_ADMIN_PERMISSIONS.some((p) => !next.includes(p))) {
    throw new HttpError(409, 'SUPER_ADMIN_PERMISSIONS_LOCKED');
  }
  const before = await c.env.DB.prepare(`SELECT permission FROM role_permissions WHERE role = ?1`).bind(role).all<{ permission: string }>();
  await c.env.DB.batch([
    c.env.DB.prepare(`DELETE FROM role_permissions WHERE role = ?1`).bind(role),
    ...next.map((p) => c.env.DB.prepare(`INSERT INTO role_permissions (role, permission) VALUES (?1, ?2)`).bind(role, p)),
    auditStatement(c, 'permissions.updated', 'role', role, { before: before.results.map((r) => r.permission), after: next }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- activity logs
adminRoutes.get('/audit-logs', requirePermission('audit.view'), async (c) => {
  const q = z
    .object({
      before: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      action: z.string().max(64).optional(),
      actorId: z.string().max(64).optional(),
    })
    .parse(c.req.query());
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.before) {
    where.push(`l.id < ?${args.length + 1}`);
    args.push(q.before);
  }
  if (q.action) {
    where.push(`l.action LIKE ?${args.length + 1}`);
    args.push(`${q.action}%`);
  }
  if (q.actorId) {
    where.push(`l.actor_id = ?${args.length + 1}`);
    args.push(q.actorId);
  }
  args.push(q.limit);
  const { results } = await c.env.DB.prepare(
    `SELECT l.id, l.action, l.entity_type AS entityType, l.entity_id AS entityId, l.detail_json AS detail, l.ip,
            l.created_at AS createdAt, l.actor_id AS actorId, u.name AS actorName, u.email AS actorEmail
       FROM audit_logs l LEFT JOIN users u ON u.id = l.actor_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY l.id DESC LIMIT ?${args.length}`,
  )
    .bind(...args)
    .all<{ id: number; detail: string }>();
  const logs = results.map((r) => ({ ...r, detail: JSON.parse(r.detail) as unknown }));
  return c.json({ logs, nextBefore: logs.length === q.limit ? logs.at(-1)!.id : null });
});
