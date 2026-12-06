import { env } from 'cloudflare:test';
import type { Role } from '@icx/shared';
import { app } from '../src/app';
import { hashDerivedKey } from '../src/lib/crypto';

export const PEPPER = 'test-pepper-0123456789';
export const SETUP = 'test-setup-token-0123456789';
export const envWithSetup = () => ({ ...env, SETUP_TOKEN: SETUP });

/** A syntactically valid derived key (what the browser would send after PBKDF2). */
export const dk = (seed: string) => (seed + 'A'.repeat(64)).replace(/[^A-Za-z0-9_-]/g, 'x').slice(0, 43);

let n = 0;
export async function createUser(role: Role, opts: { teamId?: string | null; status?: string; password?: string } = {}) {
  n++;
  const id = `u-${role}-${n}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `${id}@example.com`;
  const password = opts.password ?? `pw-${id}`;
  await env.DB.prepare(
    `INSERT INTO users (id, email, name, role, team_id, status, pwd_salt, pwd_hash, must_change_pwd)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'c2FsdHNhbHRzYWx0c2FsdA', ?7, 0)`,
  )
    .bind(id, email, `User ${id}`, role, opts.teamId ?? null, opts.status ?? 'active', await hashDerivedKey(dk(password), PEPPER))
    .run();
  return { id, email, password };
}

export async function login(email: string, password: string) {
  const res = await app.request(
    '/api/auth/login',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, derivedKey: dk(password) }) },
    env,
  );
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return { res, cookie };
}

export async function loginAs(role: Role, opts: { teamId?: string | null } = {}) {
  const u = await createUser(role, opts);
  const { cookie } = await login(u.email, u.password);
  if (!cookie.startsWith('icx_session=')) throw new Error(`login failed for ${role}`);
  return { ...u, cookie };
}

export function req(cookie: string, path: string, init: { method?: string; json?: unknown; env?: object } = {}) {
  return app.request(
    path,
    {
      method: init.method ?? 'GET',
      headers: { cookie, ...(init.json !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
    },
    init.env ?? env,
  );
}
