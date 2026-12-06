import type { MiddlewareHandler } from 'hono';
import { TEAM_SCOPED_ROLES, type Permission } from '@icx/shared';
import type { AppEnv, AuthUser } from '../env';
import { HttpError } from '../lib/http';
import { currentUser } from './session';

/** Rejects the request with 401 unless a valid session cookie is present. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await currentUser(c);
  if (!user) throw new HttpError(401, 'UNAUTHENTICATED');
  c.set('user', user);
  await next();
};

/** Rejects with 403 unless the signed-in user has at least one of the given permissions. */
export function requirePermission(...anyOf: Permission[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get('user');
    if (!user) throw new HttpError(401, 'UNAUTHENTICATED');
    if (!anyOf.some((p) => user.permissions.includes(p))) throw new HttpError(403, 'FORBIDDEN', { required: anyOf });
    await next();
  };
}

export function mustUser(user: AuthUser | undefined): AuthUser {
  if (!user) throw new HttpError(401, 'UNAUTHENTICATED');
  return user;
}

/**
 * Team scope for data queries. Team leaders only ever see their own team; a team leader
 * without a team sees nothing (never "everything").
 */
export function teamScope(user: AuthUser): { all: true } | { all: false; teamId: string | null } {
  if (TEAM_SCOPED_ROLES.includes(user.role)) return { all: false, teamId: user.teamId };
  return { all: true };
}
