import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { SETUP, createUser, dk, envWithSetup, login, loginAs, req } from './auth-helpers';

const post = (path: string, json: unknown, e: object = env, headers: Record<string, string> = {}) =>
  app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(json) }, e);

describe('login', () => {
  it('returns the real salt for known users and a stable decoy for unknown ones', async () => {
    const u = await createUser('qa_reviewer');
    const real = (await (await post('/api/auth/salt', { email: u.email })).json()) as { salt: string; iterations: number };
    expect(real.salt).toBe('c2FsdHNhbHRzYWx0c2FsdA');
    const d1 = (await (await post('/api/auth/salt', { email: 'nobody@example.com' })).json()) as { salt: string; iterations: number };
    const d2 = (await (await post('/api/auth/salt', { email: 'NOBODY@example.com' })).json()) as { salt: string };
    expect(d1.salt).toBe(d2.salt);
    expect(d1.salt).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(d1.iterations).toBe(600_000);
  });

  it('signs in, exposes /me with permissions, and signs out', async () => {
    const u = await createUser('qa_manager');
    const { res, cookie } = await login(u.email, u.password);
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/HttpOnly/i);
    expect(res.headers.get('set-cookie')).toMatch(/SameSite=Strict/i);
    const me = (await (await req(cookie, '/api/auth/me')).json()) as { user: { role: string; permissions: string[] } };
    expect(me.user.role).toBe('qa_manager');
    expect(me.user.permissions).toContain('sop.manage_rules');
    await req(cookie, '/api/auth/logout', { method: 'POST' });
    expect((await req(cookie, '/api/auth/me')).status).toBe(401);
  });

  it('rejects a wrong password with the same error as an unknown account', async () => {
    const u = await createUser('viewer');
    const bad = await post('/api/auth/login', { email: u.email, derivedKey: dk('wrong') });
    const unknown = await post('/api/auth/login', { email: 'ghost@example.com', derivedKey: dk('wrong') });
    expect(bad.status).toBe(401);
    expect(await bad.json()).toEqual(await unknown.json());
  });

  it('locks the account after 5 failed attempts', async () => {
    const u = await createUser('viewer');
    for (let i = 0; i < 5; i++) await post('/api/auth/login', { email: u.email, derivedKey: dk('wrong') });
    const { res } = await login(u.email, u.password);
    expect(res.status).toBe(423);
  });

  it('does not let pending or disabled users sign in', async () => {
    const p = await createUser('viewer', { status: 'pending' });
    expect((await login(p.email, p.password)).res.status).toBe(401);
    const d = await createUser('viewer', { status: 'disabled' });
    expect((await login(d.email, d.password)).res.status).toBe(401);
  });

  it('records logins in the activity log', async () => {
    const u = await createUser('viewer');
    await login(u.email, u.password);
    const row = await env.DB.prepare(`SELECT action FROM audit_logs WHERE actor_id = ?1 ORDER BY id DESC`).bind(u.id).first<{ action: string }>();
    expect(row?.action).toBe('auth.login');
  });

  it('refuses to work when the password pepper secret is missing', async () => {
    const res = await post('/api/auth/salt', { email: 'a@example.com' }, { ...env, PASSWORD_PEPPER: undefined });
    expect(res.status).toBe(503);
  });
});

describe('first Super Admin via /setup', () => {
  it('creates a pending super admin with an activation link, then can be activated and sign in', async () => {
    await env.DB.prepare(`UPDATE users SET status = 'disabled' WHERE role = 'super_admin'`).run();
    const res = await post('/api/setup/bootstrap-admin', { email: 'boss@example.com', name: 'Boss' }, envWithSetup(), { 'x-setup-token': SETUP });
    expect(res.status).toBe(200);
    const { activationLink } = (await res.json()) as { activationLink: string };
    const token = new URL(activationLink).searchParams.get('token')!;
    expect(new URL(activationLink).pathname).toBe('/activate');

    const info = (await (await post('/api/auth/token-info', { token })).json()) as { email: string; purpose: string };
    expect(info).toMatchObject({ email: 'boss@example.com', purpose: 'activate' });

    const set = await post('/api/auth/set-password', { token, salt: 'bmV3c2FsdG5ld3NhbHQxMg', iterations: 600000, derivedKey: dk('boss-pass') });
    expect(set.status).toBe(200);
    // One-time: the same link cannot be used again.
    expect((await post('/api/auth/set-password', { token, salt: 'bmV3c2FsdG5ld3NhbHQxMg', iterations: 600000, derivedKey: dk('x') })).status).toBe(404);

    expect((await login('boss@example.com', 'boss-pass')).res.status).toBe(200);
    // Once an active super admin exists, bootstrap is closed.
    const again = await post('/api/setup/bootstrap-admin', { email: 'other@example.com', name: 'Other' }, envWithSetup(), { 'x-setup-token': SETUP });
    expect(again.status).toBe(409);
  });

  it('requires the setup token', async () => {
    const res = await post('/api/setup/bootstrap-admin', { email: 'x@example.com', name: 'X' }, envWithSetup(), { 'x-setup-token': 'wrong-wrong-wrong-wrong' });
    expect(res.status).toBe(403);
  });
});

describe('password reset', () => {
  it('admin issues a reset link; using it changes the password and signs out other sessions', async () => {
    const admin = await loginAs('admin');
    const u = await createUser('qa_reviewer');
    const { cookie: oldSession } = await login(u.email, u.password);

    const r = await req(admin.cookie, `/api/admin/users/${u.id}/reset-link`, { method: 'POST' });
    const { link, purpose } = (await r.json()) as { link: string; purpose: string };
    expect(purpose).toBe('reset');
    const token = new URL(link).searchParams.get('token')!;
    await post('/api/auth/set-password', { token, salt: 'cmVzZXRzYWx0cmVzZXRzYQ', iterations: 600000, derivedKey: dk('new-pass') });

    expect((await req(oldSession, '/api/auth/me')).status).toBe(401);
    expect((await login(u.email, u.password)).res.status).toBe(401);
    expect((await login(u.email, 'new-pass')).res.status).toBe(200);
  });

  it('"forgot password" files one open request for administrators and never reveals whether the account exists', async () => {
    const u = await createUser('viewer');
    expect((await post('/api/auth/forgot', { email: u.email })).status).toBe(200);
    expect((await post('/api/auth/forgot', { email: u.email })).status).toBe(200);
    expect((await post('/api/auth/forgot', { email: 'ghost@example.com' })).status).toBe(200);
    const admin = await loginAs('admin');
    const list = (await (await req(admin.cookie, '/api/admin/reset-requests')).json()) as { requests: { email: string }[] };
    expect(list.requests.filter((r) => r.email === u.email)).toHaveLength(1);
    expect(list.requests.some((r) => r.email === 'ghost@example.com')).toBe(false);
  });
});

describe('CSRF guard', () => {
  it('rejects form-encoded state-changing requests', async () => {
    const res = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=b' }, env);
    expect(res.status).toBe(415);
  });
});
