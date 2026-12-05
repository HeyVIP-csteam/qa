import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app';
import { applyNextMigration, migrationStatus } from '../src/db/migrate';
import { MIGRATIONS } from '../src/db/migrations.generated';

const TOKEN = 'test-setup-token-0123456789';
const withToken = { ...env, SETUP_TOKEN: TOKEN };

describe('/api/setup', () => {
  it('is disabled when SETUP_TOKEN is not set', async () => {
    const res = await app.request('/api/setup/status', {}, env);
    expect(res.status).toBe(404);
  });

  it('rejects a wrong token', async () => {
    const res = await app.request('/api/setup/status', { headers: { 'x-setup-token': 'wrong-token-0123456789' } }, withToken);
    expect(res.status).toBe(403);
  });

  it('reports every embedded migration as applied on the test database', async () => {
    const res = await app.request('/api/setup/status', { headers: { 'x-setup-token': TOKEN } }, withToken);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { applied: string[]; pending: string[] };
    expect(body.pending).toEqual([]);
    expect(body.applied).toEqual(MIGRATIONS.map((m) => m.name));
  });

  it('migrate is a no-op when nothing is pending', async () => {
    const res = await app.request('/api/setup/migrate', { method: 'POST', headers: { 'x-setup-token': TOKEN } }, withToken);
    expect(await res.json()).toEqual({ applied: null, pending: [] });
  });
});

describe('applyNextMigration', () => {
  it('applies one pending migration atomically and records it', async () => {
    const extra = [
      ...MIGRATIONS,
      { name: '9999_test.sql', queries: ['CREATE TABLE zz_test (id INTEGER PRIMARY KEY)', "INSERT INTO zz_test (id) VALUES (1)"] },
    ];
    expect((await migrationStatus(env.DB, extra)).pending).toEqual(['9999_test.sql']);
    expect(await applyNextMigration(env.DB, extra)).toEqual({ applied: '9999_test.sql', pending: [] });
    expect((await migrationStatus(env.DB, extra)).pending).toEqual([]);
  });

  it('a failing migration changes nothing and is not recorded', async () => {
    const bad = [
      ...MIGRATIONS,
      { name: '9998_bad.sql', queries: ['CREATE TABLE zz_bad (id INTEGER PRIMARY KEY)', 'INSERT INTO no_such_table VALUES (1)'] },
    ];
    await expect(applyNextMigration(env.DB, bad)).rejects.toThrow();
    const t = await env.DB.prepare(`SELECT name FROM sqlite_master WHERE name = 'zz_bad'`).first();
    expect(t).toBeNull();
    expect((await migrationStatus(env.DB, bad)).pending).toEqual(['9998_bad.sql']);
  });
});
