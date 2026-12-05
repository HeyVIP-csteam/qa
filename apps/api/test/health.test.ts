import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app';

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
  it('has no alerts on a fresh day', async () => {
    const res = await app.request('/api/usage/banner', {}, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ alerts: [] });
  });
});
