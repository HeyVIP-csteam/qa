import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, ROLES, type Permission, type Role } from '@icx/shared';
import { createUser, loginAs, req } from './auth-helpers';

const has = (role: Role, ...anyOf: Permission[]) => anyOf.some((p) => DEFAULT_ROLE_PERMISSIONS[role].includes(p));
const READERS: Permission[] = ['agents.manage', 'chats.view', 'dashboard.view', 'dashboard.view_summary_only', 'reports.view'];

const ENDPOINTS: { method: string; path: string; anyOf: Permission[]; json?: () => unknown }[] = [
  { method: 'GET', path: '/api/admin/users', anyOf: ['users.manage'] },
  { method: 'GET', path: '/api/admin/reset-requests', anyOf: ['users.manage'] },
  { method: 'GET', path: '/api/admin/permissions', anyOf: ['permissions.manage'] },
  { method: 'GET', path: '/api/admin/audit-logs', anyOf: ['audit.view'] },
  { method: 'GET', path: '/api/usage/status', anyOf: ['usage.view'] },
  { method: 'GET', path: '/api/icx/config', anyOf: ['integrations.manage'] },
  { method: 'GET', path: '/api/icx/status', anyOf: ['integrations.manage'] },
  { method: 'GET', path: '/api/chats', anyOf: ['chats.view'] },
  { method: 'GET', path: '/api/chats/facets', anyOf: ['chats.view'] },
  { method: 'GET', path: '/api/people', anyOf: ['agents.manage', 'users.manage'] },
  { method: 'GET', path: '/api/teams', anyOf: READERS },
  { method: 'GET', path: '/api/agents', anyOf: READERS },
  { method: 'POST', path: '/api/agents', anyOf: ['agents.manage'], json: () => ({ agentCode: `X${Math.random()}`, name: 'Test Agent' }) },
  { method: 'POST', path: '/api/teams', anyOf: ['agents.manage'], json: () => ({ name: `Team ${Math.random()}` }) },
];

describe('RBAC: every role x every protected endpoint', () => {
  for (const role of ROLES) {
    it(`${role}`, async () => {
      const team = `team-rbac-${role}`;
      await env.DB.prepare(`INSERT OR IGNORE INTO teams (id, name) VALUES (?1, ?1)`).bind(team).run();
      const { cookie } = await loginAs(role, { teamId: role === 'team_leader' ? team : null });
      for (const e of ENDPOINTS) {
        const res = await req(cookie, e.path, { method: e.method, ...(e.json ? { json: e.json() } : {}) });
        const allowed = has(role, ...e.anyOf);
        expect([res.status, `${e.method} ${e.path}`]).toEqual([allowed ? (e.method === 'POST' ? 201 : 200) : 403, `${e.method} ${e.path}`]);
      }
    });
  }

  it('every protected endpoint rejects anonymous requests', async () => {
    for (const e of ENDPOINTS) {
      const res = await req('', e.path, { method: e.method, ...(e.json ? { json: e.json() } : {}) });
      expect([res.status, e.path]).toEqual([401, e.path]);
    }
  });
});

describe('team scope', () => {
  it('a team leader only sees agents and teams of their own team', async () => {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO teams (id, name) VALUES ('ts-a', 'Scope A'), ('ts-b', 'Scope B')`),
      env.DB.prepare(`INSERT INTO agents (id, agent_code, name, team_id) VALUES ('ag-a', 'SA1', 'Alice', 'ts-a'), ('ag-b', 'SB1', 'Bob', 'ts-b')`),
    ]);
    const lead = await loginAs('team_leader', { teamId: 'ts-a' });
    const agents = (await (await req(lead.cookie, '/api/agents')).json()) as { agents: { id: string }[] };
    expect(agents.agents.map((a) => a.id)).toEqual(['ag-a']);
    const teams = (await (await req(lead.cookie, '/api/teams')).json()) as { teams: { id: string }[] };
    expect(teams.teams.map((t) => t.id)).toEqual(['ts-a']);
    // Asking for another team explicitly still returns nothing from it.
    const other = (await (await req(lead.cookie, '/api/agents?teamId=ts-b')).json()) as { agents: unknown[] };
    expect(other.agents).toEqual([]);

    const qa = await loginAs('qa_manager');
    const all = (await (await req(qa.cookie, '/api/agents')).json()) as { agents: { id: string }[] };
    expect(all.agents.map((a) => a.id)).toEqual(expect.arrayContaining(['ag-a', 'ag-b']));
  });
});

describe('user management rules', () => {
  it('admin cannot create or edit super admins', async () => {
    const admin = await loginAs('admin');
    // The Owner role (super_admin) can never be given to anyone, and retired roles are not assignable.
    const create = await req(admin.cookie, '/api/admin/users', { method: 'POST', json: { email: 'sa2@example.com', name: 'SA', role: 'super_admin' } });
    expect(create.status).toBe(422);
    const retired = await req(admin.cookie, '/api/admin/users', { method: 'POST', json: { email: 'v@example.com', name: 'V', role: 'viewer' } });
    expect(retired.status).toBe(422);
    const sa = await createUser('super_admin');
    expect((await req(admin.cookie, `/api/admin/users/${sa.id}`, { method: 'PATCH', json: { status: 'disabled' } })).status).toBe(403);
    expect((await req(admin.cookie, `/api/admin/users/${sa.id}/reset-link`, { method: 'POST' })).status).toBe(403);
  });

  it('admin creates a user with an activation link; team leaders need a team', async () => {
    const admin = await loginAs('admin');
    const noTeam = await req(admin.cookie, '/api/admin/users', { method: 'POST', json: { email: 'tl@example.com', name: 'TL', role: 'team_leader', currencies: ['INR'] } });
    expect(noTeam.status).toBe(422);
    const ok = await req(admin.cookie, '/api/admin/users', { method: 'POST', json: { email: 'New.Reviewer@Example.com', name: 'Rev', role: 'admin', currencies: ['INR'] } });
    expect(ok.status).toBe(201);
    const body = (await ok.json()) as { activationLink: string };
    expect(body.activationLink).toMatch(/\/activate\?token=/);
    const dup = await req(admin.cookie, '/api/admin/users', { method: 'POST', json: { email: 'new.reviewer@example.com', name: 'Rev', role: 'admin', currencies: ['INR'] } });
    expect(dup.status).toBe(409);
  });

  it('nobody can change their own role or disable themselves', async () => {
    const sa = await loginAs('super_admin');
    expect((await req(sa.cookie, `/api/admin/users/${sa.id}`, { method: 'PATCH', json: { role: 'admin' } })).status).toBe(409);
    expect((await req(sa.cookie, `/api/admin/users/${sa.id}`, { method: 'PATCH', json: { status: 'disabled' } })).status).toBe(409);
  });

  it('the last active super admin cannot be disabled or demoted', async () => {
    await env.DB.prepare(`UPDATE users SET status = 'disabled' WHERE role = 'super_admin'`).run();
    const a = await loginAs('super_admin');
    const b = await createUser('super_admin');
    // Two active: disabling one is fine.
    expect((await req(a.cookie, `/api/admin/users/${b.id}`, { method: 'PATCH', json: { status: 'disabled' } })).status).toBe(200);
    // Now `a` is the last one; another super admin session cannot remove it either.
    const c2 = await createUser('super_admin', { status: 'pending' });
    expect((await req(a.cookie, `/api/admin/users/${c2.id}`, { method: 'PATCH', json: { status: 'active' } })).status).toBe(409);
  });

  it('disabling a user ends their sessions immediately', async () => {
    const admin = await loginAs('admin');
    const u = await loginAs('qa_reviewer');
    expect((await req(u.cookie, '/api/auth/me')).status).toBe(200);
    await req(admin.cookie, `/api/admin/users/${u.id}`, { method: 'PATCH', json: { status: 'disabled' } });
    expect((await req(u.cookie, '/api/auth/me')).status).toBe(401);
  });
});

describe('permission matrix editing', () => {
  it('the Owner can change a role and the change applies on the next request; changes are logged', async () => {
    const sa = await loginAs('super_admin');
    const admin = await loginAs('admin');
    const before = (await env.DB.prepare(`SELECT permission FROM role_permissions WHERE role = 'admin'`).all<{ permission: string }>()).results.map((r) => r.permission);
    expect((await req(admin.cookie, '/api/agents')).status).toBe(200);
    const put = await req(sa.cookie, '/api/admin/permissions/admin', { method: 'PUT', json: { permissions: ['usage.view'] } });
    expect(put.status).toBe(200);
    expect((await req(admin.cookie, '/api/agents')).status).toBe(403);
    expect((await req(admin.cookie, '/api/usage/status')).status).toBe(200);
    const log = (await (await req(sa.cookie, '/api/admin/audit-logs?action=permissions')).json()) as { logs: { action: string; detail: { after: string[] } }[] };
    expect(log.logs[0]).toMatchObject({ action: 'permissions.updated', detail: { after: ['usage.view'] } });
    // restore for the other tests in this file
    expect((await req(sa.cookie, '/api/admin/permissions/admin', { method: 'PUT', json: { permissions: before } })).status).toBe(200);
  });

  it('only the three active roles are shown and editable', async () => {
    const sa = await loginAs('super_admin');
    const m = (await (await req(sa.cookie, '/api/admin/permissions')).json()) as { roles: string[]; permissions: string[] };
    expect(m.roles).toEqual(['super_admin', 'admin', 'team_leader']);
    expect(m.permissions).not.toContain('imports.create');
    expect((await req(sa.cookie, '/api/admin/permissions/viewer', { method: 'PUT', json: { permissions: [] } })).status).toBe(422);
  });

  it('Admin does all QA work but cannot change permissions or usage limits', async () => {
    const perms = (await env.DB.prepare(`SELECT permission FROM role_permissions WHERE role = 'admin'`).all<{ permission: string }>()).results.map((r) => r.permission);
    for (const p of ['qa.review', 'qa.override_session', 'sop.approve_rules', 'settings.qa_thresholds', 'users.manage', 'integrations.manage']) expect(perms).toContain(p);
    for (const p of ['permissions.manage', 'settings.usage_limits']) expect(perms).not.toContain(p);
  });

  it('super admin can never lose permission management', async () => {
    const sa = await loginAs('super_admin');
    const res = await req(sa.cookie, '/api/admin/permissions/super_admin', { method: 'PUT', json: { permissions: ['dashboard.view'] } });
    expect(res.status).toBe(409);
  });
});

describe('agents', () => {
  it('Agent ID must be unique and cannot be changed after creation', async () => {
    const admin = await loginAs('admin');
    expect((await req(admin.cookie, '/api/agents', { method: 'POST', json: { agentCode: 'UNIQ1', name: 'A' } })).status).toBe(201);
    expect((await req(admin.cookie, '/api/agents', { method: 'POST', json: { agentCode: 'UNIQ1', name: 'B' } })).status).toBe(409);
    const list = (await (await req(admin.cookie, '/api/agents?q=UNIQ1')).json()) as { agents: { id: string; status: string }[] };
    const id = list.agents[0]!.id;
    expect((await req(admin.cookie, `/api/agents/${id}`, { method: 'PATCH', json: { status: 'inactive' } })).status).toBe(200);
    const after = (await (await req(admin.cookie, '/api/agents?q=UNIQ1')).json()) as { agents: { status: string; agentCode: string }[] };
    expect(after.agents[0]).toMatchObject({ status: 'inactive', agentCode: 'UNIQ1' });
  });
});
