import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { loginAs, req } from './auth-helpers';

describe('GET /api/health', () => {
  it('reports ok with a working database and no AI binding in tests', async () => {
    const res = await app.request('/api/health', {}, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.db).toBe('ok');
    expect(body.plan).toBe('workers-free');
    expect(body.translation).toBe('not_configured');
    expect(res.headers.get('x-request-id')).toBeTruthy();
  });

  it('returns JSON 404 for unknown routes', async () => {
    const res = await app.request('/api/nope', {}, env);
    expect(res.status).toBe(404);
  });
});

describe('GET /api/usage/banner', () => {
  it('requires sign-in', async () => {
    expect((await app.request('/api/usage/banner', {}, env)).status).toBe(401);
  });

  it('has no alerts on a fresh day', async () => {
    const { cookie } = await loginAs('viewer');
    const res = await req(cookie, '/api/usage/banner');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ alerts: [] });
  });
});

describe('JSON-only rule for state-changing requests', () => {
  it('lets the trigger Worker POST with no body (Bearer key) and still blocks form posts', async () => {
    const { app } = await import('../src/app');
    const { env } = await import('cloudflare:test');
    // The trigger Worker: empty POST with a Bearer key -> reaches the key check (401 for a wrong key), not 415.
    const trig = await app.request('/api/qa/run', { method: 'POST', headers: { authorization: 'Bearer wrong' }, body: new ReadableStream({ start: (c) => c.close() }) }, env);
    expect(trig.status).toBe(401);
    // A form post (body, not JSON) is refused.
    const form = await app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': '7' }, body: 'a=1&b=2' }, env);
    expect(form.status).toBe(415);
  });
});
